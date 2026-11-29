-- =====================================================================
-- Org calendar, phase 1: holidays, closures and events (docs/calendar.md).
--
-- calendar_events replaces non_working_days. A row is org-wide
-- (project_id null) or belongs to one project:
--
--   kind         scope         blocks scheduling?
--   holiday      org only      yes, in projects with follow_org_holidays
--   closure      org/project   yes (org closures in every project)
--   event        org/project   no, information only
--   unavailable  project+user  no, a warning (UI comes with leave, phase 2)
--
-- project_blocking_ranges() is the ONE place that decides which ranges block
-- a project. The client reads it (useNonWorkingDays, Tasks, Workload) and
-- non_working_dates() — used by work_items_snap_dates, reschedule_from and
-- reschedule_project — is rebuilt on top of it, so the two cannot drift.
--
-- Access:
--   org rows      see: org members; guests see holidays and closures only
--                 (their projects' schedules depend on them)
--                 write: org owners/admins
--   project rows  see: project viewers; write: project editors
--
-- org_id is copied from the project for project rows (and follows the
-- project if it moves org). org_id, project_id and created_by cannot be
-- changed after insert (column grants below).
--
-- Existing non_working_days rows are copied with the same ids, as project
-- closures, except "Oman Trip 1: SRS and SDP" which becomes an event. The old
-- table is left in place for clients still running the old frontend;
-- non_working_days_drop.sql copies any rows added meanwhile and drops it,
-- once the new frontend is live.
--
-- Requires organizations.sql. Run once in the Supabase SQL editor, together
-- with deploying the frontend; calendar_events_dryrun.sql checks it first
-- without changing anything.
-- =====================================================================

begin;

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

commit;
