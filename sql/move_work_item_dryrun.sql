-- =====================================================================
-- DRY RUN for move_work_item.sql — changes NOTHING.
-- Applies the migration, builds throwaway projects and tasks, moves them
-- around as a real org owner (and tries as a plain member), then raises so
-- everything rolls back. The result is the error text "DRYRUN {...}";
-- expected values at the bottom.
-- =====================================================================

-- ---- the migration (verbatim from move_work_item.sql) ---------------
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

  select coalesce(max(position), 0) + 1000 into v_pos
    from public.work_items
   where project_id = p_target_project
     and parent_id is not distinct from p_parent
     and deleted_at is null
     and id <> p_id;

  if p_target_project = v_src then
    update public.work_items
       set parent_id = p_parent, position = v_pos
     where id = p_id;
    return jsonb_build_object('moved', 1, 'deps_removed', 0, 'unassigned', 0, 'time_entries', 0);
  end if;

  delete from public.dependencies
   where project_id = v_src
     and ((predecessor_id = any(v_ids)) <> (successor_id = any(v_ids)));
  get diagnostics v_deps = row_count;

  update public.work_items
     set assignee_id = null
   where id = any(v_ids)
     and assignee_id is not null
     and public.project_role(p_target_project, assignee_id) is null;
  get diagnostics v_unassigned = row_count;

  update public.work_items
     set project_id = p_target_project,
         parent_id = p_parent,
         position = v_pos,
         start_date = start_date,
         end_date = end_date,
         planned_start = planned_start,
         planned_end = planned_end
   where id = p_id;

  update public.work_items
     set project_id = p_target_project,
         start_date = start_date,
         end_date = end_date,
         planned_start = planned_start,
         planned_end = planned_end
   where id = any(v_ids) and id <> p_id;

  update public.dependencies
     set project_id = p_target_project
   where project_id = v_src
     and predecessor_id = any(v_ids)
     and successor_id = any(v_ids);
  get diagnostics v_inner_deps = row_count;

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

-- ---- the checks -------------------------------------------------------
do $test$
declare
  U uuid;   -- owner of a shared org
  M uuid;   -- plain member of that org
  O uuid;   -- the shared org
  PO uuid;  -- U's personal org (M has no access there)
  S uuid;   -- source project (org O, Mon–Sat)
  T uuid;   -- target project (PO, Mon–Fri)
  X uuid; A uuid; A1 uuid; A2 uuid; A3 uuid; P uuid;
  cross_dep uuid; inner_dep uuid; cmt uuid; att uuid; te uuid;
  res jsonb;
  out jsonb := '{}'::jsonb;
  n int;
  r text;
begin
  select m.org_id, m.user_id into O, U
    from org_members m join organizations o on o.id = m.org_id
   where not o.is_personal and m.role = 'owner'
     and exists (select 1 from org_members m2 where m2.org_id = m.org_id and m2.role = 'member')
   limit 1;
  select user_id into M from org_members where org_id = O and role = 'member' limit 1;
  select m.org_id into PO
    from org_members m join organizations o on o.id = m.org_id
   where o.is_personal and m.user_id = U limit 1;
  out := out || jsonb_build_object('0_have_users', U is not null and M is not null and PO is not null);

  perform set_config('request.jwt.claims', json_build_object('sub', U, 'role', 'authenticated')::text, true);

  insert into projects(name, created_by, org_id, working_days)
    values ('Dry run source', U, O, '{1,2,3,4,5,6}') returning id into S;
  insert into projects(name, created_by, org_id, working_days)
    values ('Dry run target', U, PO, '{1,2,3,4,5}') returning id into T;

  -- S:  X (root)   A (root) > A1 (Sat start, assigned to M), A2 (deleted), A3
  -- T:  P (root, dated leaf)
  insert into work_items(project_id, name, start_date, end_date, position)
    values (S, 'X', '2027-01-04', '2027-01-05', 1000) returning id into X;
  insert into work_items(project_id, name, position)
    values (S, 'A', 2000) returning id into A;
  insert into work_items(project_id, parent_id, name, start_date, end_date, assignee_id, position)
    values (S, A, 'A1', '2027-01-09', '2027-01-11', M, 1000) returning id into A1;
  insert into work_items(project_id, parent_id, name, start_date, end_date, position)
    values (S, A, 'A2', '2027-01-12', '2027-01-12', 2000) returning id into A2;
  insert into work_items(project_id, parent_id, name, start_date, end_date, position)
    values (S, A, 'A3', '2027-01-12', '2027-01-13', 3000) returning id into A3;
  update work_items set deleted_at = now() where id = A2;
  insert into work_items(project_id, name, start_date, end_date, position)
    values (T, 'P', '2027-02-01', '2027-02-05', 1000) returning id into P;

  insert into dependencies(project_id, predecessor_id, successor_id, type, lag_days)
    values (S, X, A1, 'FS', 0) returning id into cross_dep;
  insert into dependencies(project_id, predecessor_id, successor_id, type, lag_days)
    values (S, A1, A3, 'FS', 0) returning id into inner_dep;
  insert into comments(work_item_id, project_id, author_id, body)
    values (A1, S, U, 'dry run') returning id into cmt;
  insert into work_item_attachments(work_item_id, project_id, storage_path, file_name, file_size, uploaded_by)
    values (A1, S, S::text || '/' || A1::text || '/dryrun.txt', 'dryrun.txt', 1, U) returning id into att;
  insert into time_entries(user_id, project_id, work_item_id, start_at, end_at)
    values (M, S, A1, '2026-01-05 08:00+00', '2026-01-05 09:00+00') returning id into te;

  -- 1. a plain member can't move into a project they can't edit
  perform set_config('request.jwt.claims', json_build_object('sub', M, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    perform public.move_work_item(A, T, P);
    out := out || jsonb_build_object('1_member_into_foreign', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('1_member_into_foreign', 'blocked'); end;
  reset role;

  -- 2. the owner moves A under P in the other project
  perform set_config('request.jwt.claims', json_build_object('sub', U, 'role', 'authenticated')::text, true);
  set local role authenticated;
  res := public.move_work_item(A, T, P);
  out := out || jsonb_build_object('2_result', res);

  -- 3. under itself is refused
  begin
    perform public.move_work_item(A, T, A1);
    out := out || jsonb_build_object('3_under_own_child', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('3_under_own_child', 'blocked'); end;

  -- 4. a parent from another project is refused
  begin
    perform public.move_work_item(A, T, X);
    out := out || jsonb_build_object('4_parent_elsewhere', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('4_parent_elsewhere', 'blocked'); end;
  reset role;

  select count(*) into n from work_items where id in (A, A1, A2, A3) and project_id = T;
  out := out || jsonb_build_object('5_subtree_in_target', n);
  select parent_id = P into r from work_items where id = A;
  out := out || jsonb_build_object('6_parent_is_P', r);
  select string_agg(level::text, ',' order by name) into r from work_items where id in (A, A1, A3);
  out := out || jsonb_build_object('6_levels_A_A1_A3', r);
  select count(*) into n from dependencies where id = cross_dep;
  out := out || jsonb_build_object('7_cross_dep_left', n);
  select project_id = T into r from dependencies where id = inner_dep;
  out := out || jsonb_build_object('7_inner_dep_moved', r);
  select (select project_id from comments where id = cmt) = T
     and (select project_id from work_item_attachments where id = att) = T
     and (select project_id from time_entries where id = te) = T into r;
  out := out || jsonb_build_object('8_comment_attachment_time_moved', r);
  select coalesce(assignee_id::text, 'null') into r from work_items where id = A1;
  out := out || jsonb_build_object('9_A1_assignee', r);
  select start_date::text into r from work_items where id = A1;
  out := out || jsonb_build_object('10_A1_start_resnapped', r);
  select planned_start::text into r from work_items where id = P;
  out := out || jsonb_build_object('11_P_committed_on_first_child', r);
  select count(*) into n from work_items where project_id = S and deleted_at is null;
  out := out || jsonb_build_object('12_left_in_source', n);

  -- 13. same-project reparent: A to the top of T; P becomes a leaf again
  set local role authenticated;
  res := public.move_work_item(A, T, null);
  reset role;
  out := out || jsonb_build_object('13_result', res);
  select coalesce(parent_id::text, 'null') || '/' || level into r from work_items where id = A;
  out := out || jsonb_build_object('13_A_parent_level', r);
  select coalesce(planned_start::text, 'null') into r from work_items where id = P;
  out := out || jsonb_build_object('13_P_planned_after', r);

  -- 14. and back to the source, under X
  set local role authenticated;
  res := public.move_work_item(A, S, X);
  reset role;
  out := out || jsonb_build_object('14_result', res);
  select count(*) into n from work_items where id in (A, A1, A2, A3) and project_id = S;
  out := out || jsonb_build_object('14_subtree_back', n);

  -- 15. anon can't call it
  set local role anon;
  begin
    perform public.move_work_item(A, T, null);
    out := out || jsonb_build_object('15_anon', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('15_anon', 'blocked'); end;
  reset role;

  select count(*) into n from pg_policies
   where schemaname = 'storage' and tablename = 'objects'
     and policyname in ('wia_storage_select', 'wia_storage_delete')
     and qual like '%work_item_attachments%';
  out := out || jsonb_build_object('16_storage_policies', n);

  select count(*) into n
    from work_items c join work_items p on p.id = c.parent_id
   where c.level <> p.level + 1;
  out := out || jsonb_build_object('17_wrong_levels_anywhere', n);

  raise exception 'DRYRUN %', out;
end
$test$;

-- Expected:
--   0_have_users true
--   1_member_into_foreign "blocked"
--   2_result {"moved": 4, "deps_removed": 1, "unassigned": 1, "time_entries": 1}
--   3_under_own_child "blocked", 4_parent_elsewhere "blocked"
--   5_subtree_in_target 4 (the deleted A2 travels too)
--   6_parent_is_P "true", 6_levels_A_A1_A3 "1,2,2"
--   7_cross_dep_left 0, 7_inner_dep_moved "true"
--   8_comment_attachment_time_moved "true"
--   9_A1_assignee "null"
--   10_A1_start_resnapped "2027-01-11" (Saturday snapped to Monday)
--   11_P_committed_on_first_child "2027-02-01"
--   12_left_in_source 1 (just X)
--   13_result {"moved": 1, ...}, 13_A_parent_level "null/0", 13_P_planned_after "null"
--   14_result {"moved": 4, "deps_removed": 0, "unassigned": 0, "time_entries": 1}
--   14_subtree_back 4
--   15_anon "blocked", 16_storage_policies 2
--   17_wrong_levels_anywhere 0 (the repair fixed the 10 drifted rows; moves keep it at 0)
