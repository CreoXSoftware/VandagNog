-- =====================================================================
-- Move a work item (and everything under it) to another project and/or
-- under another parent ("Move…" in the task drawer).
--
--   move_work_item(p_id, p_target_project, p_parent)
--     p_parent null  -> top level of the target project
--     p_parent given -> nested as the last child of that item (it must be a
--                       live item of the target project, outside the subtree)
--
-- The caller must be an editor of both projects (is_member is false while a
-- project is deleted, so neither side can be in the bin).
--
-- A cross-project move takes the whole subtree along, including soft-deleted
-- descendants (a restore must bring them back under their parent, in the
-- project the parent now lives in). Everything that carries a project_id for
-- those items follows:
--   * dependencies inside the subtree move along; dependencies between the
--     subtree and the rest of the old project are deleted (the
--     enforce_dependency_rules trigger only allows same-project edges);
--   * comments and attachment rows move along;
--   * time entries on those items move along, so time stays with its task
--     (the time_entries RLS insists an entry's project matches its task's);
--   * an assignee with no access to the target project is unassigned.
-- Dates are re-snapped to the target project's calendar (the snap trigger
-- fires because the date columns are in the SET list), then
-- reschedule_project() resolves any dependency the snap made tight.
--
-- Attachment files stay where they are in storage (under the old project's
-- folder). The storage policies below also accept the attachment row's own
-- project, so members of the target project can still open them.
--
-- Returns {"moved", "deps_removed", "unassigned", "time_entries"}.
--
-- Also fixes the level cascade trigger (it missed reparents) and repairs
-- the levels that drifted because of it — see the end of this file.
--
-- Not applied automatically — run once in the Supabase SQL editor
-- (move_work_item_dryrun.sql first).
-- =====================================================================

create or replace function public.move_work_item(
  p_id uuid,
  p_target_project uuid,
  p_parent uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_src uuid;
  v_old_parent uuid;
  v_ids uuid[];
  v_pos int;
  v_deps int := 0;
  v_unassigned int := 0;
  v_time int := 0;
  v_inner_deps int := 0;
begin
  select project_id, parent_id into v_src, v_old_parent
    from public.work_items
   where id = p_id and deleted_at is null
     for update;
  if v_src is null then
    raise exception 'Work item not found or deleted';
  end if;
  if not public.is_member(v_src, 'editor') then
    raise exception 'Not authorized to move work items out of this project';
  end if;
  if p_target_project is null or not public.is_member(p_target_project, 'editor') then
    raise exception 'Not authorized to move work items into that project';
  end if;

  -- The item and every descendant, deleted ones included.
  with recursive subtree as (
    select id from public.work_items where id = p_id
    union all
    select w.id from public.work_items w join subtree s on w.parent_id = s.id
  )
  select array_agg(id) into v_ids from subtree;

  if p_parent is not null then
    if p_parent = any(v_ids) then
      raise exception 'A task cannot be moved under itself or one of its sub-tasks';
    end if;
    perform 1 from public.work_items
     where id = p_parent and project_id = p_target_project and deleted_at is null
       for update;
    if not found then
      raise exception 'The chosen parent task is not in that project';
    end if;
  end if;

  if p_target_project = v_src and p_parent is not distinct from v_old_parent then
    return jsonb_build_object('moved', 0, 'deps_removed', 0, 'unassigned', 0, 'time_entries', 0);
  end if;

  -- Last among its new siblings (positions are spaced by 1000).
  select coalesce(max(position), 0) + 1000 into v_pos
    from public.work_items
   where project_id = p_target_project
     and parent_id is not distinct from p_parent
     and deleted_at is null
     and id <> p_id;

  -- Same project: a plain reparent. The level and rollup triggers do the rest.
  if p_target_project = v_src then
    update public.work_items
       set parent_id = p_parent, position = v_pos
     where id = p_id;
    return jsonb_build_object('moved', 1, 'deps_removed', 0, 'unassigned', 0, 'time_entries', 0);
  end if;

  -- 1. Edges between the subtree and the rest of the old project can't survive.
  delete from public.dependencies
   where project_id = v_src
     and ((predecessor_id = any(v_ids)) <> (successor_id = any(v_ids)));
  get diagnostics v_deps = row_count;

  -- 2. Unassign people who can't see the target project (before the move, so
  --    enforce_assignee_membership never sees a stranger on the new project).
  update public.work_items
     set assignee_id = null
   where id = any(v_ids)
     and assignee_id is not null
     and public.project_role(p_target_project, assignee_id) is null;
  get diagnostics v_unassigned = row_count;

  -- 3. The item itself: new project, new parent, last position. Touching the
  --    date columns re-snaps them to the target calendar.
  update public.work_items
     set project_id = p_target_project,
         parent_id = p_parent,
         position = v_pos,
         start_date = start_date,
         end_date = end_date,
         planned_start = planned_start,
         planned_end = planned_end
   where id = p_id;

  -- 4. Its descendants: new project, same shape.
  update public.work_items
     set project_id = p_target_project,
         start_date = start_date,
         end_date = end_date,
         planned_start = planned_start,
         planned_end = planned_end
   where id = any(v_ids) and id <> p_id;

  -- 5. Edges inside the subtree follow it.
  update public.dependencies
     set project_id = p_target_project
   where project_id = v_src
     and predecessor_id = any(v_ids)
     and successor_id = any(v_ids);
  get diagnostics v_inner_deps = row_count;

  -- 6. Comments, attachment rows and time follow the task.
  update public.comments
     set project_id = p_target_project
   where work_item_id = any(v_ids);

  update public.work_item_attachments
     set project_id = p_target_project
   where work_item_id = any(v_ids);

  update public.time_entries
     set project_id = p_target_project
   where work_item_id = any(v_ids);
  get diagnostics v_time = row_count;

  -- 7. A re-snap can tighten an edge that came along; push only violations.
  if v_inner_deps > 0 then
    -- reschedule_project builds its work tables as `on commit drop` temp
    -- tables, so a second call in the same transaction would collide.
    drop table if exists pg_temp._eff, pg_temp._q;
    perform public.reschedule_project(p_target_project);
  end if;

  return jsonb_build_object(
    'moved', array_length(v_ids, 1),
    'deps_removed', v_deps,
    'unassigned', v_unassigned,
    'time_entries', v_time
  );
end;
$function$;

revoke execute on function public.move_work_item(uuid, uuid, uuid) from public, anon;
grant execute on function public.move_work_item(uuid, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Attachment files: readable/deletable through their folder's project (as
-- before) OR through the attachment row's project, which is where a moved
-- task's files now belong.
-- ---------------------------------------------------------------------
drop policy if exists wia_storage_select on storage.objects;
create policy wia_storage_select on storage.objects
  for select
  using (
    bucket_id = 'work-item-attachments'
    and (
      public.is_member(((storage.foldername(name))[1])::uuid, 'member')
      or exists (
        select 1 from public.work_item_attachments a
         where a.storage_path = objects.name
           and public.is_member(a.project_id, 'member')
      )
    )
  );

drop policy if exists wia_storage_delete on storage.objects;
create policy wia_storage_delete on storage.objects
  for delete
  using (
    bucket_id = 'work-item-attachments'
    and (
      public.is_member(((storage.foldername(name))[1])::uuid, 'member')
      or exists (
        select 1 from public.work_item_attachments a
         where a.storage_path = objects.name
           and public.is_member(a.project_id, 'member')
      )
    )
  );

-- ---------------------------------------------------------------------
-- Level cascade fix. work_items_cascade_level_trg was `AFTER UPDATE OF
-- level`, which only fires when `level` is in the statement's SET list.
-- A reparent sets parent_id and lets work_items_set_level (BEFORE) change
-- the level, so the trigger never fired and grandchildren kept their old
-- level (10 rows in live data on 2026-12-04). Fire on any real change.
-- ---------------------------------------------------------------------
drop trigger if exists work_items_cascade_level_trg on public.work_items;
create trigger work_items_cascade_level_trg
  after update on public.work_items
  for each row
  when (new.level is distinct from old.level)
  execute function public.work_items_cascade_level();

-- One-off repair of the levels that drifted.
do $repair$
declare
  n int;
  passes int := 0;
begin
  update public.work_items set level = 0 where parent_id is null and level <> 0;
  loop
    passes := passes + 1;
    update public.work_items c
       set level = p.level + 1
      from public.work_items p
     where p.id = c.parent_id
       and c.level is distinct from p.level + 1;
    get diagnostics n = row_count;
    exit when n = 0 or passes > 100;
  end loop;
end
$repair$;
