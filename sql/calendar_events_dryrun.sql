-- =====================================================================
-- DRY RUN for calendar_events.sql — changes NOTHING.
-- Runs the migration, then exercises org holidays, closures, events and
-- project rows as real users under RLS (including the server's snapping),
-- then raises an exception so everything rolls back. The result is the
-- error text "DRYRUN {...}"; expected values are at the bottom.
-- Generated from calendar_events.sql; re-generate if that file changes.
-- =====================================================================

-- 1. Per-project switch: follow the org's public holidays (closures always apply).
alter table public.projects
  add column follow_org_holidays boolean not null default true;

-- It is a project setting like working_days: owners only.
create or replace function public.guard_project_update()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if auth.uid() is null then return new; end if;  -- SQL editor / service role
  if new.created_by is distinct from old.created_by then
    raise exception 'A project''s creator cannot be changed';
  end if;
  if new.org_id is distinct from old.org_id
     and coalesce(current_setting('app.project_move', true), '') <> 'on' then
    raise exception 'Use move_project_to_org to move a project to another organization';
  end if;
  if (new.name, new.description, new.working_days, new.client_id, new.follow_org_holidays)
       is distinct from (old.name, old.description, old.working_days, old.client_id, old.follow_org_holidays)
     and public.project_role(old.id, auth.uid()) is distinct from 'owner' then
    raise exception 'Only project owners can change the project''s settings';
  end if;
  return new;
end $function$;

-- 2. The table.
create table public.calendar_events (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  user_id    uuid references auth.users(id) on delete cascade,
  kind       text not null check (kind in ('holiday', 'closure', 'event', 'unavailable')),
  title      text not null check (char_length(btrim(title)) between 1 and 120),
  notes      text check (char_length(notes) <= 2000),
  start_date date not null,
  end_date   date not null,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_events_range check (end_date >= start_date and end_date - start_date < 366),
  -- Public holidays are org-wide.
  constraint calendar_events_holiday_org check (kind <> 'holiday' or project_id is null),
  -- Only "unavailable" names a person, and only within a project
  -- (org-wide absence is leave, phase 2).
  constraint calendar_events_person check (
    (kind = 'unavailable') = (user_id is not null)
    and (kind <> 'unavailable' or project_id is not null)
  )
);

create index calendar_events_org_idx on public.calendar_events (org_id, start_date);
create index calendar_events_project_idx on public.calendar_events (project_id, start_date)
  where project_id is not null;
-- FK cascades from auth.users.
create index calendar_events_user_idx on public.calendar_events (user_id) where user_id is not null;
create index calendar_events_created_by_idx on public.calendar_events (created_by);

create trigger calendar_events_touch
  before update on public.calendar_events
  for each row execute function public.touch_updated_at();

-- A project row always carries its project's org (callers need not send it,
-- and cannot send a wrong one).
create or replace function public.calendar_events_set_org()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.project_id is not null then
    select p.org_id into new.org_id from public.projects p where p.id = new.project_id;
  end if;
  return new;
end $function$;

create trigger calendar_events_set_org
  before insert on public.calendar_events
  for each row execute function public.calendar_events_set_org();

-- ...and keeps it when the project moves to another org.
create or replace function public.projects_move_calendar_events()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  update public.calendar_events set org_id = new.org_id where project_id = new.id;
  return null;
end $function$;

create trigger projects_move_calendar_events
  after update of org_id on public.projects
  for each row when (new.org_id is distinct from old.org_id)
  execute function public.projects_move_calendar_events();

revoke execute on function public.calendar_events_set_org() from public, anon, authenticated;
revoke execute on function public.projects_move_calendar_events() from public, anon, authenticated;

-- 3. Row level security.
alter table public.calendar_events enable row level security;

create policy calendar_events_select on public.calendar_events
  for select to authenticated
  using (
    case
      when project_id is null then
        public.is_org_member(org_id, case when kind in ('holiday', 'closure') then 'guest' else 'member' end)
      else public.is_member(project_id, 'viewer')
    end
  );

create policy calendar_events_insert on public.calendar_events
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and case
          when project_id is null then public.is_org_member(org_id, 'admin')
          else public.is_member(project_id, 'editor')
        end
  );

create policy calendar_events_update on public.calendar_events
  for update to authenticated
  using (
    case
      when project_id is null then public.is_org_member(org_id, 'admin')
      else public.is_member(project_id, 'editor')
    end
  )
  with check (
    case
      when project_id is null then public.is_org_member(org_id, 'admin')
      else public.is_member(project_id, 'editor')
    end
  );

create policy calendar_events_delete on public.calendar_events
  for delete to authenticated
  using (
    case
      when project_id is null then public.is_org_member(org_id, 'admin')
      else public.is_member(project_id, 'editor')
    end
  );

revoke all on public.calendar_events from public, anon, authenticated;
grant select, delete on public.calendar_events to authenticated;
grant insert (org_id, project_id, user_id, kind, title, notes, start_date, end_date)
  on public.calendar_events to authenticated;
grant update (user_id, kind, title, notes, start_date, end_date)
  on public.calendar_events to authenticated;

alter publication supabase_realtime add table public.calendar_events;

-- 4. Copy today's project non-working days (same ids), dropping two first:
-- the "xx" test row (Toets1, 28 May) and Perdeby's "Public holiday" (16 June),
-- which the org holidays replace.
delete from public.non_working_days
 where id in ('81f7a8d7-2ab9-4066-81e3-eb2dffac0e37', '4977a251-fa9c-48e6-99b0-e02396abf09d');

insert into public.calendar_events
  (id, org_id, project_id, kind, title, start_date, end_date, created_by, created_at)
select n.id, p.org_id, n.project_id,
       case when n.id = '88549dc8-f32a-4bd8-af40-bf2e34bb0214' then 'event' else 'closure' end,
       coalesce(left(nullif(btrim(n.reason), ''), 120), 'Non-working day'),
       n.start_date, n.end_date, n.created_by, n.created_at
  from public.non_working_days n
  join public.projects p on p.id = n.project_id;

-- 5. Which ranges block each project. Runs as the caller (RLS applies);
-- guests can read org holidays and closures, so their snapping matches.
create or replace function public.project_blocking_ranges(p_project_ids uuid[])
 returns table (
   project_id uuid,
   event_id   uuid,
   kind       text,
   title      text,
   start_date date,
   end_date   date,
   org_wide   boolean
 )
 language sql
 stable
 set search_path to 'public'
as $function$
  select p.id, e.id, e.kind, e.title, e.start_date, e.end_date, e.project_id is null
    from public.projects p
    join public.calendar_events e on e.org_id = p.org_id
   where p.id = any (p_project_ids)
     and (
           (e.kind = 'closure' and (e.project_id is null or e.project_id = p.id))
        or (e.kind = 'holiday' and e.project_id is null and p.follow_org_holidays)
         )
   order by p.id, e.start_date;
$function$;

revoke execute on function public.project_blocking_ranges(uuid[]) from public, anon;
grant execute on function public.project_blocking_ranges(uuid[]) to authenticated;

-- The server's scheduling calendar, now from the same ranges.
create or replace function public.non_working_dates(p_project_id uuid)
 returns date[]
 language sql
 stable
 set search_path to 'public'
as $function$
  select coalesce(array_agg(distinct g.d::date), '{}'::date[])
    from public.project_blocking_ranges(array[p_project_id]) r,
         lateral generate_series(r.start_date::timestamp, r.end_date::timestamp, interval '1 day') as g(d);
$function$;


-- ---------------------------------------------------------------------
-- Tests (as real users under RLS). Monday 2099-01-05 is the test day.
-- ---------------------------------------------------------------------
do $test$
declare
  out jsonb := '{}';
  O uuid; P uuid; M uuid; C uuid; G uuid; X uuid;
  hol uuid; ev uuid; clo uuid; pc uuid;
  n int; r text; d date;
begin
  -- An org with a member and an owner/admin; a live project in it, preferably
  -- one a guest of the org belongs to.
  select m.org_id into O from org_members m join organizations o on o.id = m.org_id
   where not o.is_personal
   group by m.org_id
  having count(*) filter (where m.role = 'member') >= 1
     and count(*) filter (where m.role in ('owner', 'admin')) >= 1
   order by count(*) filter (where m.role = 'guest') desc
   limit 1;
  select user_id into M from org_members where org_id = O and role = 'member' order by user_id limit 1;
  select user_id into C from org_members where org_id = O and role in ('owner', 'admin') order by user_id limit 1;
  select m.user_id, pm.project_id into G, P
    from org_members m join project_members pm on pm.user_id = m.user_id
    join projects p on p.id = pm.project_id and p.org_id = O and p.deleted_at is null
   where m.org_id = O and m.role = 'guest'
   limit 1;
  if P is null then
    select id into P from projects where org_id = O and deleted_at is null limit 1;
  end if;
  select id into X from auth.users u
   where not exists (select 1 from org_members m where m.org_id = O and m.user_id = u.id) limit 1;
  out := out || jsonb_build_object('0_have_guest', G is not null, '0_have_outsider', X is not null);

  -- 1. migration copied every old row, the Oman trip as an event
  select count(*) into n from non_working_days nw where not exists (select 1 from calendar_events e where e.id = nw.id);
  out := out || jsonb_build_object('1_rows_not_copied', n);
  select kind into r from calendar_events where id = '88549dc8-f32a-4bd8-af40-bf2e34bb0214';
  out := out || jsonb_build_object('1_oman_kind', coalesce(r, 'missing'));
  select count(*) into n from calendar_events where id <> '88549dc8-f32a-4bd8-af40-bf2e34bb0214' and kind <> 'closure';
  out := out || jsonb_build_object('1_others_not_closure', n);
  select count(*) into n from calendar_events
   where id in ('81f7a8d7-2ab9-4066-81e3-eb2dffac0e37', '4977a251-fa9c-48e6-99b0-e02396abf09d');
  out := out || jsonb_build_object('1_dropped_rows_copied', n);
  select count(*) into n from calendar_events where id <> '88549dc8-f32a-4bd8-af40-bf2e34bb0214';
  out := out || jsonb_build_object('1_closures_copied', n);

  -- 2. a member cannot add an org holiday
  perform set_config('request.jwt.claims', json_build_object('sub', M, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    insert into calendar_events (org_id, kind, title, start_date, end_date) values (O, 'holiday', 'Dry run', '2099-01-05', '2099-01-05');
    out := out || jsonb_build_object('2_member_org_holiday', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('2_member_org_holiday', 'blocked'); end;
  reset role;

  -- 3. the owner/admin adds an org holiday and an org event
  perform set_config('request.jwt.claims', json_build_object('sub', C, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into calendar_events (org_id, kind, title, start_date, end_date)
  values (O, 'holiday', 'Dry run holiday', '2099-01-05', '2099-01-05') returning id into hol;
  insert into calendar_events (org_id, kind, title, start_date, end_date)
  values (O, 'event', 'Dry run event', '2099-01-07', '2099-01-07') returning id into ev;
  select case when created_by = C then 'mine' else 'other (bad)' end into r from calendar_events where id = hol;
  out := out || jsonb_build_object('3_admin_holiday', r);
  begin
    update calendar_events set org_id = gen_random_uuid() where id = hol;
    out := out || jsonb_build_object('3_move_org', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('3_move_org', 'blocked'); end;
  reset role;

  -- 4. the holiday blocks the project: the member sees it in the ranges and
  --    the server snaps a task off it; the event does not block
  perform set_config('request.jwt.claims', json_build_object('sub', M, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from project_blocking_ranges(array[P]) where event_id = hol;
  out := out || jsonb_build_object('4_ranges_has_holiday', n);
  select count(*) into n from project_blocking_ranges(array[P]) where event_id = ev;
  out := out || jsonb_build_object('4_ranges_has_event', n);
  d := snap_date_forward('2099-01-05', working_days(P), non_working_dates(P));
  out := out || jsonb_build_object('4_snap_off_holiday', d);
  reset role;

  -- 5. a project that does not follow org holidays ignores it...
  --    (as the SQL editor: no JWT, so the owner-only guard lets it through)
  perform set_config('request.jwt.claims', '', true);
  update projects set follow_org_holidays = false where id = P;
  select count(*) into n from unnest(non_working_dates(P)) as t(day) where t.day = '2099-01-05';
  out := out || jsonb_build_object('5_unfollowed_holiday', n);
  -- ...but not an org closure
  insert into calendar_events (org_id, kind, title, start_date, end_date, created_by)
  values (O, 'closure', 'Dry run closure', '2099-01-12', '2099-01-12', C) returning id into clo;
  select count(*) into n from unnest(non_working_dates(P)) as t(day) where t.day = '2099-01-12';
  out := out || jsonb_build_object('5_unfollowed_closure', n);
  update projects set follow_org_holidays = true where id = P;

  -- 6. only a project owner may flip the switch (member = editor)
  r := public.project_role(P, M);  -- as the SQL editor; users cannot call it
  perform set_config('request.jwt.claims', json_build_object('sub', M, 'role', 'authenticated')::text, true);
  set local role authenticated;
  if r = 'owner' then
    out := out || jsonb_build_object('6_member_switch', 'skipped (member owns project)');
  else
    begin
      update projects set follow_org_holidays = false where id = P;
      out := out || jsonb_build_object('6_member_switch', 'allowed (bad)');
    exception when others then out := out || jsonb_build_object('6_member_switch', 'blocked'); end;
  end if;

  -- 7. the member (project editor) adds a project closure; a forged org_id is
  --    replaced with the project's org
  insert into calendar_events (org_id, project_id, kind, title, start_date, end_date)
  values (gen_random_uuid(), P, 'closure', 'Dry run project closure', '2099-01-14', '2099-01-14') returning id into pc;
  select case when org_id = O then 'project org' else 'forged (bad)' end into r from calendar_events where id = pc;
  out := out || jsonb_build_object('7_project_closure_org', r);
  select count(*) into n from project_blocking_ranges(array[P]) where event_id = pc;
  out := out || jsonb_build_object('7_ranges_has_project_closure', n);

  -- 8. a project holiday, a person-less "unavailable" and a backwards range are refused
  begin
    insert into calendar_events (project_id, org_id, kind, title, start_date, end_date) values (P, O, 'holiday', 'x', '2099-01-05', '2099-01-05');
    out := out || jsonb_build_object('8_project_holiday', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('8_project_holiday', 'blocked'); end;
  begin
    insert into calendar_events (project_id, org_id, kind, title, start_date, end_date) values (P, O, 'unavailable', 'x', '2099-01-05', '2099-01-05');
    out := out || jsonb_build_object('8_unavailable_no_person', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('8_unavailable_no_person', 'blocked'); end;
  begin
    insert into calendar_events (project_id, org_id, kind, title, start_date, end_date) values (P, O, 'closure', 'x', '2099-01-06', '2099-01-05');
    out := out || jsonb_build_object('8_backwards', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('8_backwards', 'blocked'); end;

  -- 9. the member cannot change or delete the org holiday
  update calendar_events set title = 'hacked' where id = hol;
  delete from calendar_events where id = hol;
  reset role;
  select case when title = 'hacked' then 'changed (bad)' else 'unchanged' end into r from calendar_events where id = hol;
  out := out || jsonb_build_object('9_member_edit_org_row', coalesce(r, 'deleted (bad)'));

  -- 10. a guest sees org holidays/closures but not org events, and cannot add any
  if G is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', G, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from calendar_events where id in (hol, clo);
    out := out || jsonb_build_object('10_guest_sees_holiday_closure', n);
    select count(*) into n from calendar_events where id = ev;
    out := out || jsonb_build_object('10_guest_sees_org_event', n);
    select count(*) into n from project_blocking_ranges(array[P]) where event_id = hol;
    out := out || jsonb_build_object('10_guest_ranges_has_holiday', n);
    begin
      insert into calendar_events (org_id, kind, title, start_date, end_date) values (O, 'closure', 'x', '2099-01-05', '2099-01-05');
      out := out || jsonb_build_object('10_guest_org_add', 'allowed (bad)');
    exception when others then out := out || jsonb_build_object('10_guest_org_add', 'blocked'); end;
    reset role;
  end if;

  -- 11. an outsider sees nothing and cannot add
  if X is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', X, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from calendar_events where org_id = O;
    out := out || jsonb_build_object('11_outsider_sees', n);
    select count(*) into n from project_blocking_ranges(array[P]);
    out := out || jsonb_build_object('11_outsider_ranges', n);
    begin
      insert into calendar_events (org_id, project_id, kind, title, start_date, end_date) values (O, P, 'closure', 'x', '2099-01-05', '2099-01-05');
      out := out || jsonb_build_object('11_outsider_add', 'allowed (bad)');
    exception when others then out := out || jsonb_build_object('11_outsider_add', 'blocked'); end;
    reset role;
  end if;

  -- 12. the member deletes their project closure; the admin deletes the org rows
  perform set_config('request.jwt.claims', json_build_object('sub', M, 'role', 'authenticated')::text, true);
  set local role authenticated;
  delete from calendar_events where id = pc;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', C, 'role', 'authenticated')::text, true);
  set local role authenticated;
  delete from calendar_events where id in (hol, ev, clo);
  reset role;
  select count(*) into n from calendar_events where id in (pc, hol, ev, clo);
  out := out || jsonb_build_object('12_left', n);

  -- 13. anon has no access
  set local role anon;
  begin
    perform 1 from calendar_events;
    out := out || jsonb_build_object('13_anon', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('13_anon', 'blocked'); end;
  reset role;

  raise exception 'DRYRUN %', out;
end
$test$;

-- Expected:
--   0_have_guest true, 0_have_outsider true (10_* / 11_* are skipped when false)
--   1_rows_not_copied 0, 1_oman_kind "event", 1_others_not_closure 0,
--   1_dropped_rows_copied 0, 1_closures_copied 3
--   2_member_org_holiday "blocked"
--   3_admin_holiday "mine", 3_move_org "blocked"
--   4_ranges_has_holiday 1, 4_ranges_has_event 0, 4_snap_off_holiday "2099-01-06"
--      (assuming the project works Tuesdays)
--   5_unfollowed_holiday 0, 5_unfollowed_closure 1
--   6_member_switch "blocked"
--   7_project_closure_org "project org", 7_ranges_has_project_closure 1
--   8_project_holiday "blocked", 8_unavailable_no_person "blocked", 8_backwards "blocked"
--   9_member_edit_org_row "unchanged"
--   10_guest_sees_holiday_closure 2, 10_guest_sees_org_event 0,
--   10_guest_ranges_has_holiday 1, 10_guest_org_add "blocked"
--   11_outsider_sees 0, 11_outsider_ranges 0, 11_outsider_add "blocked"
--   12_left 0, 13_anon "blocked"
