import { useEffect, useRef, useState, useMemo } from 'react';
import { Drawer } from '@/components/ui/Drawer';
import { Badge } from '@/components/ui/Badge';
import { Input, Textarea } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { DisabledHint } from '@/components/ui/DisabledHint';
import { WorkingDayPicker } from '@/components/ui/WorkingDayPicker';
import { cn, formatDate } from '@/lib/utils';
import type { Dependency, BlockingRange, ProjectMember, WorkItem } from '@/types/db';
import { CalendarCheck, FolderInput, TriangleAlert } from 'lucide-react';
import { useUpdateWorkItem, useRescheduleFrom, useSetPlannedRange } from '@/hooks/useWorkItems';
import { buildCalendar, parseDate, toDateString, type WorkCalendar } from '@/components/gantt/ganttUtils';
import { computeSuccessorBinding } from '@/lib/cascade';
import { hasPlannedRange, plannedOverflow } from '@/lib/plannedRange';
import { DependencyEditor } from './DependencyEditor';
import { CommentThread } from './CommentThread';
import { AttachmentsSection } from './AttachmentsSection';
import { MoveWorkItemDialog } from './MoveWorkItemDialog';
import { TaskTimerButton } from '@/components/tracker/TaskTimerButton';
import { toast } from 'sonner';
import { Avatar } from '@/components/ui/Avatar';
import { displayName } from '@/lib/userDisplay';
import { useT } from '@/lib/i18n';
import { useCurrentOrg } from '@/lib/currentOrg';
import { AssigneeLeaveWarning } from '@/components/leave/AssigneeLeaveWarning';
import {
  parseDurationInput,
  workItemDurationLabel,
  endDateFromStartAndDuration,
} from '@/lib/duration';
import { levelLabel, outlineNumbers, statusOf, statusStyle } from '@/lib/levels';

interface Props {
  workItem: WorkItem;
  allItems: WorkItem[];
  dependencies: Dependency[];
  workingDays: number[];
  nonWorkingDays: BlockingRange[];
  members: ProjectMember[];
  canEdit: boolean;
  autoFocusName?: boolean;
  /** Put the cursor at the end of the description (and scroll to it). */
  autoFocusDescription?: boolean;
  initialTab?: 'details' | 'comments';
  onNameFocused?: () => void;
  onDescriptionFocused?: () => void;
  onClose: () => void;
  onNavigate: (id: string) => void;
  /** The project's organization, for the assignee's leave (default: the current one). */
  orgId?: string;
}

export function WorkItemDrawer({ workItem, allItems, dependencies, workingDays, nonWorkingDays, members, canEdit, autoFocusName, autoFocusDescription, initialTab, onNameFocused, onDescriptionFocused, onClose, onNavigate, orgId }: Props) {
  const { org: currentOrg } = useCurrentOrg();
  const update = useUpdateWorkItem();
  const reschedule = useRescheduleFrom();
  const setRange = useSetPlannedRange();
  const [tab, setTab] = useState<'details' | 'comments'>(initialTab ?? 'comments');
  const [moveOpen, setMoveOpen] = useState(false);
  const t = useT();

  const calendar = useMemo(() => buildCalendar(workingDays, nonWorkingDays), [workingDays, nonWorkingDays]);
  const todayIso = useMemo(() => toDateString(new Date()), []);
  const headerStatusStyle = statusStyle(statusOf(workItem, todayIso));

  // Slider draft: range input fires onChange on every step during drag. If we
  // patch on each tick the per-mutation invalidate refetches can race with later
  // PATCHes and snap the value back. Hold a local draft; commit on release.
  const [progressDraft, setProgressDraft] = useState<number | null>(null);
  useEffect(() => { setProgressDraft(null); }, [workItem.id]);
  const sliderValue = progressDraft ?? workItem.progress;
  function commitProgress() {
    if (progressDraft == null) return;
    if (progressDraft !== workItem.progress) patch({ progress: progressDraft });
    setProgressDraft(null);
  }

  // ASAP binding from incoming dependencies — earliest legal start/end. Drives
  // date-input min and the final guard in handleDateChange.
  const { startBindingStr, endBindingStr } = useMemo(() => {
    const b = computeSuccessorBinding({
      successorId: workItem.id,
      items: allItems,
      dependencies,
      calendar,
    });
    return {
      startBindingStr: b.startBinding ? toDateString(b.startBinding) : null,
      endBindingStr: b.endBinding ? toDateString(b.endBinding) : null,
    };
  }, [workItem.id, allItems, dependencies, calendar]);

  const breadcrumb = useMemo(() => buildBreadcrumb(workItem, allItems), [workItem, allItems]);
  const children = useMemo(() => allItems.filter((i) => i.parent_id === workItem.id), [allItems, workItem.id]);
  const numbers = useMemo(() => outlineNumbers(allItems), [allItems]);
  const isLeaf = children.length === 0;
  const committed = !isLeaf && hasPlannedRange(workItem);
  const overflow = committed ? plannedOverflow(workItem, calendar) : { before: 0, after: 0 };
  // Leaves edit their own dates; parents edit their committed range (start/end
  // only — duration and progress still roll up).
  const canEditDates = canEdit && isLeaf;
  const permReason = !canEdit ? t('workItem.permReason') : null;
  const dateReason = !canEdit
    ? permReason
    : !isLeaf
      ? t('workItem.dateReason')
      : null;

  function patch(patch: Partial<WorkItem>) {
    update.mutate(
      { id: workItem.id, project_id: workItem.project_id, patch },
      { onError: (e) => toast.error((e as Error).message) },
    );
  }

  function handleDateChange(newStart: string | null, newEnd: string | null) {
    if (!newStart || !newEnd) {
      patch({ start_date: newStart, end_date: newEnd });
      return;
    }
    if (newEnd < newStart) {
      toast.error(t('cascade.endBeforeStart'));
      return;
    }
    // Final guard against typing/pasting a date that violates an ASAP binding.
    // The picker disables those days but the text input could still accept one.
    if (
      (startBindingStr && newStart < startBindingStr) ||
      (endBindingStr && newEnd < endBindingStr)
    ) {
      toast.error(t('cascade.violatesBinding'));
      return;
    }
    reschedule.mutate(
      { project_id: workItem.project_id, work_item_id: workItem.id, new_start: newStart, new_end: newEnd },
      { onError: (e) => toast.error((e as Error).message) },
    );
  }

  // Parent: pick a start or end to commit (a fit parent commits its current
  // span with the picked side changed).
  function handleRangeChange(newStart: string | null, newEnd: string | null) {
    if (!newStart || !newEnd) return;
    if (newEnd < newStart) {
      toast.error(t('cascade.endBeforeStart'));
      return;
    }
    if (
      (startBindingStr && newStart < startBindingStr) ||
      (endBindingStr && newEnd < endBindingStr)
    ) {
      toast.error(t('cascade.violatesBinding'));
      return;
    }
    setRange.mutate(
      { project_id: workItem.project_id, work_item_id: workItem.id, planned_start: newStart, planned_end: newEnd },
      { onError: (e) => toast.error((e as Error).message) },
    );
  }

  function fitToSubtasks() {
    setRange.mutate(
      { project_id: workItem.project_id, work_item_id: workItem.id, planned_start: null, planned_end: null },
      { onError: (e) => toast.error((e as Error).message) },
    );
  }

  async function handleDurationChange(workDays: number) {
    if (!workItem.start_date) {
      try {
        await update.mutateAsync({
          id: workItem.id,
          project_id: workItem.project_id,
          patch: { duration_days: workDays },
        });
      } catch (e) {
        toast.error((e as Error).message);
        return;
      }
      // If predecessors exist with dates, kick cascade so this task's dates get computed.
      const preds = dependencies
        .filter((d) => d.successor_id === workItem.id)
        .map((d) => allItems.find((w) => w.id === d.predecessor_id))
        .filter((w): w is typeof workItem => !!w && !!w.start_date && !!w.end_date);
      if (preds.length === 0) return;
      const latest = preds.reduce((a, b) => (a.end_date! > b.end_date! ? a : b));
      reschedule.mutate(
        {
          project_id: workItem.project_id,
          work_item_id: latest.id,
          new_start: latest.start_date!,
          new_end: latest.end_date!,
        },
        { onError: (e) => toast.error((e as Error).message) },
      );
      return;
    }
    const newEnd = endDateFromStartAndDuration(workItem.start_date, workDays, calendar);
    if (!newEnd) return;
    handleDateChange(workItem.start_date, newEnd);
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={
        <div className="flex items-center gap-2 text-xs">
          {breadcrumb.map((b, i) => (
            <span key={b.id} className="flex items-center gap-1">
              {i > 0 && <span className="text-neutral-400 dark:text-neutral-500">›</span>}
              {i < breadcrumb.length - 1 ? (
                <button
                  className="text-blue-600 dark:text-blue-400 hover:underline truncate max-w-[140px]"
                  onClick={() => onNavigate(b.id)}
                >
                  <span className="text-neutral-400 dark:text-neutral-500 tabular-nums mr-1">{numbers.get(b.id) ?? ''}</span>
                  {b.name}
                </button>
              ) : (
                <span className="truncate max-w-[180px]">
                  <span className="text-neutral-400 dark:text-neutral-500 tabular-nums mr-1">{numbers.get(b.id) ?? ''}</span>
                  {b.name}
                </span>
              )}
            </span>
          ))}
        </div>
      }
    >
      <div className="p-4 space-y-4">
        <div className="flex items-center gap-2">
          <Badge className={cn(headerStatusStyle.bar, headerStatusStyle.text)}>{levelLabel(workItem.level)}</Badge>
          <span className="text-[10px] tabular-nums text-neutral-500 dark:text-neutral-400">#{numbers.get(workItem.id) ?? ''}</span>
          {!isLeaf && (
            <span className="flex items-center gap-1 text-[10px] text-neutral-500 dark:text-neutral-400">
              {committed && <CalendarCheck size={11} />}
              {committed ? t('workItem.committedParent') : t('workItem.fitParent')}
            </span>
          )}
          <div className="flex-1" />
          <TaskTimerButton workItemId={workItem.id} projectId={workItem.project_id} variant="button" />
          {canEdit && (
            <button
              type="button"
              onClick={() => setMoveOpen(true)}
              title={t('workItem.move.buttonHint')}
              className="flex items-center gap-1 px-1.5 h-6 rounded text-[11px] whitespace-nowrap bg-neutral-100 text-neutral-600 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700"
            >
              <FolderInput size={11} />
              {t('workItem.move.button')}
            </button>
          )}
        </div>
        {moveOpen && <MoveWorkItemDialog workItem={workItem} open={moveOpen} onOpenChange={setMoveOpen} />}

        <DisabledHint disabled={!canEdit} reason={permReason}>
          <NameField
            value={workItem.name}
            disabled={!canEdit}
            autoFocus={autoFocusName}
            onAutoFocused={onNameFocused}
            onSave={(v) => patch({ name: v })}
          />
        </DisabledHint>

        <DisabledHint disabled={!canEdit} reason={permReason}>
          <DescField
            value={workItem.description ?? ''}
            disabled={!canEdit}
            autoFocus={autoFocusDescription}
            onAutoFocused={onDescriptionFocused}
            onSave={(v) => patch({ description: v || null })}
          />
        </DisabledHint>

        <DisabledHint disabled={!canEdit} reason={permReason}>
          <DeliverableField value={workItem.deliverable ?? ''} disabled={!canEdit} onSave={(v) => patch({ deliverable: v || null })} />
        </DisabledHint>

        <div className="grid grid-cols-3 gap-3">
          {isLeaf ? (
            <>
              <Field label={t('workItem.start')}>
                <DisabledHint disabled={!canEditDates} reason={dateReason}>
                  <WorkingDayPicker
                    value={workItem.start_date}
                    calendar={calendar}
                    disabled={!canEditDates}
                    minDate={startBindingStr}
                    onChange={(v) => handleDateChange(v, workItem.end_date)}
                  />
                </DisabledHint>
              </Field>
              <Field label={t('workItem.end')}>
                <DisabledHint disabled={!canEditDates} reason={dateReason}>
                  <WorkingDayPicker
                    value={workItem.end_date}
                    calendar={calendar}
                    disabled={!canEditDates}
                    minDate={endBindingStr}
                    onChange={(v) => handleDateChange(workItem.start_date, v)}
                  />
                </DisabledHint>
              </Field>
            </>
          ) : (
            <>
              {/* Parent: the committed range (a fit parent shows, and commits
                  from, its current span). */}
              <Field label={t('workItem.start')}>
                <DisabledHint disabled={!canEdit} reason={permReason}>
                  <WorkingDayPicker
                    value={committed ? workItem.planned_start : workItem.start_date}
                    calendar={calendar}
                    disabled={!canEdit}
                    minDate={startBindingStr}
                    onChange={(v) =>
                      handleRangeChange(v, committed ? workItem.planned_end : workItem.end_date)
                    }
                  />
                </DisabledHint>
              </Field>
              <Field label={t('workItem.end')}>
                <DisabledHint disabled={!canEdit} reason={permReason}>
                  <WorkingDayPicker
                    value={committed ? workItem.planned_end : workItem.end_date}
                    calendar={calendar}
                    disabled={!canEdit}
                    minDate={endBindingStr}
                    onChange={(v) =>
                      handleRangeChange(committed ? workItem.planned_start : workItem.start_date, v)
                    }
                  />
                </DisabledHint>
              </Field>
            </>
          )}
          <Field label={t('workItem.duration')}>
            <DisabledHint disabled={!canEditDates} reason={dateReason}>
              <DurationField
                start={workItem.start_date}
                end={workItem.end_date}
                durationDays={workItem.duration_days}
                calendar={calendar}
                disabled={!canEditDates}
                onCommit={handleDurationChange}
              />
            </DisabledHint>
          </Field>
        </div>

        {!isLeaf && (
          <div className="-mt-2 space-y-1 text-[11px]">
            {committed ? (
              <>
                {(overflow.before > 0 || overflow.after > 0) && (
                  <div className="text-neutral-500 dark:text-neutral-400 tabular-nums">
                    {t('workItem.effectiveSpan', {
                      start: formatDate(parseDate(workItem.start_date)),
                      end: formatDate(parseDate(workItem.end_date)),
                    })}
                  </div>
                )}
                {overflow.before > 0 && (
                  <div className="flex items-start gap-1 text-fuchsia-700 dark:text-fuchsia-400">
                    <TriangleAlert size={12} className="mt-px shrink-0" />
                    {t('workItem.overflowBefore', { count: overflow.before })}
                  </div>
                )}
                {overflow.after > 0 && (
                  <div className="flex items-start gap-1 text-fuchsia-700 dark:text-fuchsia-400">
                    <TriangleAlert size={12} className="mt-px shrink-0" />
                    {t('workItem.overflowAfter', { count: overflow.after })}
                  </div>
                )}
                {canEdit && (
                  <button
                    type="button"
                    onClick={fitToSubtasks}
                    disabled={setRange.isPending}
                    title={t('workItem.fitToSubtasksHint')}
                    className="text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-40"
                  >
                    {t('workItem.fitToSubtasks')}
                  </button>
                )}
              </>
            ) : (
              <div className="text-neutral-500 dark:text-neutral-400">{t('workItem.fitParentHint')}</div>
            )}
          </div>
        )}

        <Field label={t('workItem.assignee')}>
          <div className="flex items-center gap-2">
            {workItem.assignee_id ? (
              <Avatar user={members.find((m) => m.user_id === workItem.assignee_id)} size="sm" />
            ) : (
              <div className="h-6 w-6 rounded-full bg-neutral-100 dark:bg-neutral-800 border border-dashed border-neutral-300 dark:border-neutral-700" />
            )}
            <DisabledHint disabled={!canEdit} reason={permReason} className="flex-1">
              <Select
                disabled={!canEdit}
                value={workItem.assignee_id ?? ''}
                onChange={(e) => patch({ assignee_id: e.target.value || null })}
                className="flex-1"
              >
                <option value="">{t('workItem.unassigned')}</option>
                {/* People who can work on it: viewers can't update a task. */}
                {members
                  .filter((m) => m.role !== 'viewer' || m.user_id === workItem.assignee_id)
                  .map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {displayName(m)}
                    </option>
                  ))}
              </Select>
            </DisabledHint>
          </div>
          <AssigneeLeaveWarning
            orgId={orgId ?? currentOrg.id}
            userId={workItem.assignee_id}
            name={displayName(members.find((m) => m.user_id === workItem.assignee_id))}
            start={workItem.start_date}
            end={workItem.end_date}
          />
        </Field>

        <Field label={t('workItem.progress', { pct: sliderValue })}>
          <DisabledHint disabled={!canEditDates} reason={dateReason}>
            {/* Train-station-map slider: a horizontal line with 5 stations.
                Native <input> sits transparent on top for keyboard + pointer; visuals below render the line and stops. */}
            <div className={cn('relative h-6 select-none', !canEditDates && 'opacity-40')}>
              {/* Base line (full track) */}
              <div className="absolute left-[7px] right-[7px] top-1/2 -translate-y-1/2 h-[3px] rounded-full bg-neutral-300 dark:bg-neutral-700 pointer-events-none" />
              {/* Travelled segment, up to current value */}
              <div
                className={cn('absolute left-[7px] top-1/2 -translate-y-1/2 h-[3px] rounded-full pointer-events-none', headerStatusStyle.bar)}
                style={{ width: `calc((100% - 14px) * ${sliderValue} / 100)` }}
              />
              {/* Stations */}
              {[0, 25, 50, 75, 100].map((v) => {
                const reached = v <= sliderValue;
                const current = v === sliderValue;
                return (
                  <div
                    key={v}
                    className={cn(
                      'absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 pointer-events-none transition-[width,height]',
                      current ? 'w-4 h-4' : 'w-3 h-3',
                      reached
                        ? cn(headerStatusStyle.bar, 'border-white dark:border-neutral-900')
                        : 'bg-white dark:bg-neutral-900 border-neutral-400 dark:border-neutral-600',
                    )}
                    style={{ left: `calc(7px + (100% - 14px) * ${v} / 100)` }}
                  />
                );
              })}
              <input
                type="range"
                min={0}
                max={100}
                step={25}
                disabled={!canEditDates}
                value={sliderValue}
                onChange={(e) => setProgressDraft(Number(e.target.value))}
                onPointerUp={commitProgress}
                onKeyUp={commitProgress}
                onBlur={commitProgress}
                aria-label={t('workItem.progress', { pct: sliderValue })}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
              />
            </div>
          </DisabledHint>
        </Field>

        <div className="border-t border-neutral-200 dark:border-neutral-800 -mx-4 px-4 pt-3">
          <SectionHeader>{t('workItem.dependencies')}</SectionHeader>
          <DependencyEditor
            workItem={workItem}
            allItems={allItems}
            dependencies={dependencies}
            canEdit={canEdit}
            onNavigate={onNavigate}
          />
        </div>

        {children.length > 0 && (
          <div className="border-t border-neutral-200 dark:border-neutral-800 -mx-4 px-4 pt-3">
            <SectionHeader>{t('workItem.children', { count: children.length })}</SectionHeader>
            <div className="space-y-1">
              {children.map((c) => {
                const childStatusStyle = statusStyle(statusOf(c, todayIso));
                return (
                <button
                  key={c.id}
                  onClick={() => onNavigate(c.id)}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2 text-sm"
                >
                  <Badge className={cn(childStatusStyle.bar, childStatusStyle.text)}>{levelLabel(c.level)}</Badge>
                  <span className="text-[11px] tabular-nums text-neutral-400 dark:text-neutral-500">{numbers.get(c.id) ?? ''}</span>
                  <span className="flex-1 truncate">{c.name}</span>
                  <span className="text-[11px] text-neutral-400 dark:text-neutral-500">{c.progress}%</span>
                </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="border-t border-neutral-200 dark:border-neutral-800 -mx-4 px-4 pt-3">
          <SectionHeader>{t('workItem.attachments')}</SectionHeader>
          <AttachmentsSection
            workItemId={workItem.id}
            projectId={workItem.project_id}
            canEdit={canEdit}
          />
        </div>

        <div className="border-t border-neutral-200 dark:border-neutral-800 -mx-4 px-4 pt-3">
          <div className="flex gap-1 mb-2 bg-neutral-100 dark:bg-neutral-800 rounded p-0.5 w-fit text-xs">
            <button
              onClick={() => setTab('details')}
              className={`px-3 h-6 rounded ${tab === 'details' ? 'bg-white dark:bg-neutral-900 shadow-sm' : ''}`}
            >
              {t('workItem.meta')}
            </button>
            <button
              onClick={() => setTab('comments')}
              className={`px-3 h-6 rounded ${tab === 'comments' ? 'bg-white dark:bg-neutral-900 shadow-sm' : ''}`}
            >
              {t('workItem.comments')}
            </button>
          </div>

          {tab === 'details' && (
            <div className="text-xs text-neutral-500 dark:text-neutral-400 space-y-1">
              <div>{t('workItem.createdAt', { date: formatDate(workItem.created_at) })}</div>
              <div>{t('workItem.updatedAt', { date: formatDate(workItem.updated_at) })}</div>
            </div>
          )}
          {tab === 'comments' && (
            <CommentThread
              workItemId={workItem.id}
              projectId={workItem.project_id}
              members={members}
              canEdit={canEdit}
            />
          )}
        </div>
      </div>
    </Drawer>
  );
}

function DurationField({
  start,
  end,
  durationDays,
  calendar,
  disabled,
  onCommit,
}: {
  start: string | null;
  end: string | null;
  durationDays: number | null;
  calendar: WorkCalendar;
  disabled: boolean;
  onCommit: (workDays: number) => void;
}) {
  const t = useT();
  const display = workItemDurationLabel(start, end, calendar, durationDays);
  const [v, setV] = useState(display);
  useEffect(() => setV(display), [display]);

  function commit() {
    if (v.trim() === '' || v === display) {
      setV(display);
      return;
    }
    const parsed = parseDurationInput(v);
    if (parsed === null) {
      toast.error(t('workItem.durationInvalid'));
      setV(display);
      return;
    }
    onCommit(parsed);
  }

  return (
    <Input
      value={v}
      disabled={disabled}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setV(display);
          (e.target as HTMLInputElement).blur();
        }
      }}
      placeholder={t('workItem.durationPlaceholder')}
    />
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[11px] font-medium text-neutral-600 dark:text-neutral-400 mb-1 uppercase tracking-wide">{label}</label>
      {children}
    </div>
  );
}

function SectionHeader({ children }: { children: React.ReactNode }) {
  return <div className="text-[11px] font-medium text-neutral-600 dark:text-neutral-400 uppercase tracking-wide mb-2">{children}</div>;
}

function NameField({
  value,
  disabled,
  autoFocus,
  onAutoFocused,
  onSave,
}: {
  value: string;
  disabled: boolean;
  autoFocus?: boolean;
  onAutoFocused?: () => void;
  onSave: (v: string) => void;
}) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => setV(value), [value]);
  useEffect(() => {
    if (autoFocus && !disabled && ref.current) {
      ref.current.focus();
      ref.current.select();
      onAutoFocused?.();
    }
  }, [autoFocus, disabled, onAutoFocused]);
  return (
    <input
      ref={ref}
      className="w-full text-xl font-semibold bg-transparent focus:outline-none focus:bg-neutral-50 dark:focus:bg-neutral-800 rounded px-1 py-0.5 disabled:opacity-60"
      value={v}
      disabled={disabled}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && v.trim() && onSave(v.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

function DescField({
  value,
  disabled,
  autoFocus,
  onAutoFocused,
  onSave,
}: {
  value: string;
  disabled: boolean;
  autoFocus?: boolean;
  onAutoFocused?: () => void;
  onSave: (v: string) => void;
}) {
  const [v, setV] = useState(value);
  const t = useT();
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => setV(value), [value]);
  useEffect(() => {
    if (!autoFocus) return;
    const el = ref.current;
    if (el && !disabled) {
      el.focus();
      // Next frame: when switching tasks the new text lands a render later.
      requestAnimationFrame(() => {
        const n = el.value.length;
        el.setSelectionRange(n, n);
      });
    }
    // Done either way: a read-only description cannot take the cursor.
    onAutoFocused?.();
  }, [autoFocus, disabled, onAutoFocused]);
  return (
    <div>
      <label className="block text-[11px] font-medium text-neutral-600 dark:text-neutral-400 mb-1 uppercase tracking-wide">{t('common.description')}</label>
      <Textarea
        ref={ref}
        value={v}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v !== value && onSave(v)}
        placeholder={t('workItem.descriptionPlaceholder')}
        rows={3}
      />
    </div>
  );
}

function DeliverableField({ value, disabled, onSave }: { value: string; disabled: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  const t = useT();
  useEffect(() => setV(value), [value]);
  return (
    <div>
      <label className="block text-[11px] font-medium text-neutral-600 dark:text-neutral-400 mb-1 uppercase tracking-wide">{t('workItem.deliverable')}</label>
      <Textarea
        value={v}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v !== value && onSave(v)}
        placeholder={t('workItem.deliverablePlaceholder')}
        rows={2}
      />
    </div>
  );
}

function buildBreadcrumb(item: WorkItem, all: WorkItem[]): WorkItem[] {
  const path: WorkItem[] = [item];
  let current = item;
  while (current.parent_id) {
    const parent = all.find((i) => i.id === current.parent_id);
    if (!parent) break;
    path.unshift(parent);
    current = parent;
  }
  return path;
}
