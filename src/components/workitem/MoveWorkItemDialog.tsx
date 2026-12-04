import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { CornerDownRight, Search, TriangleAlert } from 'lucide-react';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { useTasksData } from '@/hooks/useTasksData';
import { useMoveWorkItem } from '@/hooks/useWorkItems';
import { collectSubtreeIds } from '@/lib/workItemTree';
import { levelLabel, outlineNumbers, siblingCompare } from '@/lib/levels';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { WorkItem } from '@/types/db';

interface Props {
  workItem: WorkItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface PickRow {
  item: WorkItem;
  depth: number;
}

// Move a task (with its sub-tasks) to another project of the organization, or
// nest it under another task. The move itself is the move_work_item RPC.
export function MoveWorkItemDialog({ workItem, open, onOpenChange }: Props) {
  const t = useT();
  const nav = useNavigate();
  const { data, isLoading } = useTasksData();
  const move = useMoveWorkItem();

  const [projectId, setProjectId] = useState(workItem.project_id);
  const [parentId, setParentId] = useState<string | null>(workItem.parent_id);
  const [query, setQuery] = useState('');

  const projects = useMemo(
    () => (data?.projects ?? []).filter((p) => data?.editableProjectIds.has(p.id)),
    [data],
  );
  const subtree = useMemo(
    () => (data ? collectSubtreeIds(data.items, workItem.id) : new Set([workItem.id])),
    [data, workItem.id],
  );
  const crossProject = projectId !== workItem.project_id;

  // The target project's tree, minus the item being moved and its sub-tasks.
  const { rows, numbers } = useMemo(() => {
    if (!data) return { rows: [] as PickRow[], numbers: new Map<string, string>() };
    const items = data.items.filter((w) => w.project_id === projectId && !w.deleted_at);
    const numbers = outlineNumbers(items);
    const byParent = new Map<string | null, WorkItem[]>();
    for (const w of items) {
      const k = w.parent_id ?? null;
      const arr = byParent.get(k);
      if (arr) arr.push(w);
      else byParent.set(k, [w]);
    }
    for (const arr of byParent.values()) arr.sort(siblingCompare);
    const out: PickRow[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const w of byParent.get(parent) ?? []) {
        if (subtree.has(w.id)) continue;
        out.push({ item: w, depth });
        walk(w.id, depth + 1);
      }
    };
    walk(null, 0);
    return { rows: out, numbers };
  }, [data, projectId, subtree]);

  const q = query.trim().toLowerCase();
  const shownRows = q ? rows.filter((r) => r.item.name.toLowerCase().includes(q)) : rows;

  // What a cross-project move gives up.
  const { depsRemoved, unassigned } = useMemo(() => {
    if (!data || !crossProject) return { depsRemoved: 0, unassigned: 0 };
    const depsRemoved = data.dependencies.filter(
      (d) => subtree.has(d.predecessor_id) !== subtree.has(d.successor_id),
    ).length;
    const canWork = new Set(data.membership[projectId] ?? []);
    const unassigned = data.items.filter(
      (w) => subtree.has(w.id) && w.assignee_id && !canWork.has(w.assignee_id),
    ).length;
    return { depsRemoved, unassigned };
  }, [data, crossProject, subtree, projectId]);

  const unchanged = !crossProject && (parentId ?? null) === (workItem.parent_id ?? null);
  const targetName = projects.find((p) => p.id === projectId)?.name ?? '';

  function pickProject(id: string) {
    setProjectId(id);
    setParentId(id === workItem.project_id ? workItem.parent_id : null);
    setQuery('');
  }

  async function submit() {
    try {
      const res = await move.mutateAsync({
        id: workItem.id,
        from_project_id: workItem.project_id,
        to_project_id: projectId,
        parent_id: parentId,
      });
      onOpenChange(false);
      const parts = [t('workItem.move.done', { count: res.moved })];
      if (res.deps_removed > 0) parts.push(t('workItem.move.doneDeps', { count: res.deps_removed }));
      if (res.unassigned > 0) parts.push(t('workItem.move.doneUnassigned', { count: res.unassigned }));
      if (res.time_entries > 0) parts.push(t('workItem.move.doneTime', { count: res.time_entries }));
      toast.success(parts.join(' · '), crossProject
        ? {
            action: {
              label: t('workItem.move.openProject'),
              onClick: () =>
                nav({ to: '/projects/$projectId', params: { projectId }, search: { item: workItem.id } }),
            },
          }
        : undefined);
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('workItem.move.title', { name: workItem.name })} className="w-[520px]">
        <div className="space-y-3 text-sm">
          <label className="block space-y-1">
            <span className="text-xs text-neutral-500 dark:text-neutral-400">{t('workItem.move.project')}</span>
            <Select
              className="w-full"
              value={projectId}
              onChange={(e) => pickProject(e.target.value)}
              disabled={isLoading}
            >
              {/* Keep the current project listed even before data arrives. */}
              {!projects.some((p) => p.id === workItem.project_id) && (
                <option value={workItem.project_id}>{t('workItem.move.currentProject')}</option>
              )}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.id === workItem.project_id ? ` (${t('workItem.move.current')})` : ''}
                </option>
              ))}
            </Select>
          </label>

          <div className="space-y-1">
            <span className="text-xs text-neutral-500 dark:text-neutral-400">{t('workItem.move.parent')}</span>
            <div className="relative">
              <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-neutral-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('workItem.move.search')}
                className="w-full h-8 pl-7 pr-2 text-xs rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 focus:outline-none focus:ring-2 focus:ring-neutral-400"
              />
            </div>
            <div className="h-64 overflow-y-auto rounded-md border border-neutral-200 dark:border-neutral-800">
              {!q && (
                <PickButton selected={parentId === null} onClick={() => setParentId(null)} depth={0}>
                  <span className="italic text-neutral-600 dark:text-neutral-300">{t('workItem.move.topLevel')}</span>
                </PickButton>
              )}
              {isLoading && (
                <div className="p-3 text-xs text-neutral-500 dark:text-neutral-400">{t('common.loading')}</div>
              )}
              {shownRows.map((r) => (
                <PickButton
                  key={r.item.id}
                  selected={parentId === r.item.id}
                  onClick={() => setParentId(r.item.id)}
                  depth={q ? 0 : r.depth + 1}
                >
                  <span className="text-[10px] text-neutral-400 dark:text-neutral-500 shrink-0">{levelLabel(r.item.level)}</span>
                  <span className="text-[10px] tabular-nums text-neutral-400 dark:text-neutral-500 shrink-0">
                    {numbers.get(r.item.id) ?? ''}
                  </span>
                  <span className="truncate">{r.item.name}</span>
                  {r.item.id === workItem.parent_id && !crossProject && (
                    <span className="text-[10px] text-neutral-400 dark:text-neutral-500 shrink-0">
                      ({t('workItem.move.current')})
                    </span>
                  )}
                </PickButton>
              ))}
              {!isLoading && q && shownRows.length === 0 && (
                <div className="p-3 text-xs text-neutral-500 dark:text-neutral-400">{t('workItem.move.noMatch')}</div>
              )}
            </div>
          </div>

          <div className="text-xs text-neutral-500 dark:text-neutral-400 space-y-1">
            {subtree.size > 1 && <div>{t('workItem.move.subtree', { count: subtree.size - 1 })}</div>}
            {crossProject && <div>{t('workItem.move.follows', { project: targetName })}</div>}
            {depsRemoved > 0 && (
              <div className="flex items-start gap-1 text-amber-700 dark:text-amber-400">
                <TriangleAlert size={12} className="mt-0.5 shrink-0" />
                {t('workItem.move.warnDeps', { count: depsRemoved })}
              </div>
            )}
            {unassigned > 0 && (
              <div className="flex items-start gap-1 text-amber-700 dark:text-amber-400">
                <TriangleAlert size={12} className="mt-0.5 shrink-0" />
                {t('workItem.move.warnAssignees', { count: unassigned, project: targetName })}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
            <Button onClick={submit} disabled={unchanged || move.isPending || isLoading}>
              {move.isPending ? t('workItem.move.moving') : t('workItem.move.submit')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PickButton({
  selected,
  onClick,
  depth,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  depth: number;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full flex items-center gap-1.5 h-7 pr-2 text-left text-xs border-b border-neutral-100 dark:border-neutral-800',
        selected
          ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200'
          : 'hover:bg-neutral-50 dark:hover:bg-neutral-800',
      )}
      style={{ paddingLeft: 8 + depth * 14 }}
    >
      {selected ? <CornerDownRight size={12} className="shrink-0 text-blue-600 dark:text-blue-400" /> : <span className="w-3 shrink-0" />}
      {children}
    </button>
  );
}
