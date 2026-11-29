-- =====================================================================
-- ALREADY APPLIED (2026-11-27): leave.sql is live, so this no longer runs.
-- The later leave_notify change is in leave_notify_names.sql.
-- DRY RUN for leave.sql — changes NOTHING.
-- Runs the migration, then exercises requesting, approving, declining,
-- cancelling, notifications, privacy and balances (with carry-over) as real
-- CreoX users under RLS, then raises an exception so everything rolls back.
-- The result is the error text "DRYRUN {...}"; expected values are at the
-- bottom. Generated from leave.sql; re-generate if that file changes.
-- =====================================================================

-- 1. Org settings.
alter table public.organizations
  add column leave_approver_id uuid references auth.users(id) on delete set null,
  add column working_days int[] not null default '{1,2,3,4,5}'
    check (working_days <@ array[1,2,3,4,5,6,7] and cardinality(working_days) between 1 and 7),
  add column financial_year_start_month int not null default 3
    check (financial_year_start_month between 1 and 12);

create index organizations_leave_approver_idx on public.organizations (leave_approver_id)
  where leave_approver_id is not null;

update public.organizations
   set leave_approver_id = '20fee679-a7ad-4eee-a81e-fde5ff332366'
 where id = '87c72f2a-34d4-4734-b6cf-e3e41990a935';

-- The approver, or an org owner/admin.
create or replace function public.is_leave_manager(p_org uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select public.is_org_member(p_org, 'admin')
      or exists (
           select 1 from public.organizations o
            where o.id = p_org and o.leave_approver_id = auth.uid()
              and public.is_org_member(p_org, 'member')
         );
$function$;

-- Members read the leave settings (organizations itself is owners/admins only).
create or replace function public.org_leave_settings(p_org uuid)
 returns table (leave_approver_id uuid, working_days int[], financial_year_start_month int)
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select o.leave_approver_id, o.working_days, o.financial_year_start_month
    from public.organizations o
   where o.id = p_org and public.is_org_member(p_org, 'member');
$function$;

create or replace function public.set_org_leave_settings(
  p_org uuid,
  p_approver uuid,
  p_working_days int[],
  p_financial_year_start_month int
)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if not public.is_org_member(p_org, 'admin') then
    raise exception 'Only organization owners and admins can change leave settings';
  end if;
  if p_approver is not null and not exists (
       select 1 from public.org_members m
        where m.org_id = p_org and m.user_id = p_approver and m.role in ('owner', 'admin')
     ) then
    raise exception 'The leave approver must be an owner or admin of the organization';
  end if;
  update public.organizations
     set leave_approver_id = p_approver,
         working_days = (select array_agg(distinct d order by d) from unnest(p_working_days) d),
         financial_year_start_month = p_financial_year_start_month
   where id = p_org;
end $function$;

-- 2. Leave requests.
create table public.leave_requests (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  leave_type    text not null check (leave_type in ('annual', 'sick', 'family', 'unpaid', 'other')),
  start_date    date not null,
  end_date      date not null,
  half_start    boolean not null default false,
  half_end      boolean not null default false,
  days          numeric(5,1) not null check (days > 0),
  note          text check (char_length(note) <= 1000),
  status        text not null check (status in ('pending', 'approved', 'declined', 'cancelled')),
  decided_by    uuid references auth.users(id) on delete set null,
  decided_at    timestamptz,
  decision_note text check (char_length(decision_note) <= 1000),
  cancelled_by  uuid references auth.users(id) on delete set null,
  cancelled_at  timestamptz,
  created_by    uuid references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint leave_requests_range check (end_date >= start_date and end_date - start_date < 366),
  constraint leave_requests_one_half check (not (start_date = end_date and half_start and half_end))
);

create index leave_requests_org_idx on public.leave_requests (org_id, start_date);
create index leave_requests_user_idx on public.leave_requests (user_id, start_date);
create index leave_requests_decided_by_idx on public.leave_requests (decided_by) where decided_by is not null;
create index leave_requests_cancelled_by_idx on public.leave_requests (cancelled_by) where cancelled_by is not null;
create index leave_requests_created_by_idx on public.leave_requests (created_by);

create trigger leave_requests_touch
  before update on public.leave_requests
  for each row execute function public.touch_updated_at();

alter table public.leave_requests enable row level security;

create policy leave_requests_select on public.leave_requests
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_leave_manager(org_id));

revoke all on public.leave_requests from public, anon, authenticated;
grant select on public.leave_requests to authenticated;

alter publication supabase_realtime add table public.leave_requests;

-- 3. Allowances.
create table public.leave_allowances (
  org_id     uuid not null references public.organizations(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  year       int not null check (year between 2000 and 2100),
  leave_type text not null check (leave_type in ('annual', 'sick', 'family', 'unpaid', 'other')),
  days       numeric(5,1) not null check (days between 0 and 366),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (org_id, user_id, year, leave_type)
);

create index leave_allowances_user_idx on public.leave_allowances (user_id);
create index leave_allowances_updated_by_idx on public.leave_allowances (updated_by);

alter table public.leave_allowances enable row level security;

create policy leave_allowances_select on public.leave_allowances
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_leave_manager(org_id));

revoke all on public.leave_allowances from public, anon, authenticated;
grant select on public.leave_allowances to authenticated;

-- Set (or, with null days, clear) one allowance. Owners/admins only.
create or replace function public.set_leave_allowance(
  p_org uuid, p_user uuid, p_year int, p_type text, p_days numeric
)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if not public.is_org_member(p_org, 'admin') then
    raise exception 'Only organization owners and admins can set leave allowances';
  end if;
  if not exists (select 1 from public.org_members m
                  where m.org_id = p_org and m.user_id = p_user and m.role <> 'guest') then
    raise exception 'Not a member of this organization';
  end if;
  if p_days is null then
    delete from public.leave_allowances a
     where a.org_id = p_org and a.user_id = p_user and a.year = p_year and a.leave_type = p_type;
  else
    insert into public.leave_allowances as a (org_id, user_id, year, leave_type, days, updated_by, updated_at)
    values (p_org, p_user, p_year, p_type, p_days, auth.uid(), now())
    on conflict (org_id, user_id, year, leave_type)
    do update set days = excluded.days, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  end if;
end $function$;

-- 4. Counting days.
create or replace function public.leave_days(
  p_org uuid, p_from date, p_to date, p_half_start boolean, p_half_end boolean
)
 returns numeric
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_wd int[];
  v_n numeric := 0;
  v_first boolean := false;
  v_last boolean := false;
  d date;
begin
  if not public.is_org_member(p_org, 'member') and auth.uid() is not null then
    raise exception 'Not a member of this organization';
  end if;
  if p_to < p_from then return 0; end if;
  select o.working_days into v_wd from public.organizations o where o.id = p_org;
  for d in select g::date from generate_series(p_from, p_to, interval '1 day') g loop
    if extract(isodow from d)::int = any (v_wd)
       and not exists (
         select 1 from public.calendar_events e
          where e.org_id = p_org and e.project_id is null
            and e.kind in ('holiday', 'closure')
            and d between e.start_date and e.end_date
       ) then
      v_n := v_n + 1;
      if d = p_from then v_first := true; end if;
      if d = p_to then v_last := true; end if;
    end if;
  end loop;
  if p_half_start and v_first then v_n := v_n - 0.5; end if;
  if p_half_end and v_last and not (p_from = p_to and p_half_start) then v_n := v_n - 0.5; end if;
  return greatest(v_n, 0)::numeric(5,1);
end $function$;

-- The part of a request that falls in one calendar year.
create or replace function public.leave_days_in_year(r public.leave_requests, p_year int)
 returns numeric
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select case
    when r.end_date < make_date(p_year, 1, 1) or r.start_date > make_date(p_year, 12, 31) then 0
    when r.start_date >= make_date(p_year, 1, 1) and r.end_date <= make_date(p_year, 12, 31) then r.days
    else public.leave_days(
      r.org_id,
      greatest(r.start_date, make_date(p_year, 1, 1)),
      least(r.end_date, make_date(p_year, 12, 31)),
      r.half_start and r.start_date >= make_date(p_year, 1, 1),
      r.half_end and r.end_date <= make_date(p_year, 12, 31)
    )
  end;
$function$;

-- 5. Notification events.
alter table public.notifications drop constraint notifications_event_type_check;
alter table public.notifications add constraint notifications_event_type_check
  check (event_type = any (array[
    'assigned', 'mentioned_in_comment', 'comment_on_assigned_item', 'invited',
    'predecessor_moved', 'assigned_item_deleted', 'feedback_received', 'feedback_status',
    'leave_requested', 'leave_decided', 'leave_cancelled'
  ]));

-- Who hears about a person's leave: the approver, or — without a usable one,
-- or when the approver is the person — every owner/admin but the person.
create or replace function public.leave_recipients(p_org uuid, p_person uuid)
 returns setof uuid
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  with appr as (
    select o.leave_approver_id as id
      from public.organizations o
      join public.org_members m on m.org_id = o.id and m.user_id = o.leave_approver_id
     where o.id = p_org and m.role in ('owner', 'admin') and o.leave_approver_id <> p_person
  )
  select id from appr
  union all
  select m.user_id from public.org_members m
   where m.org_id = p_org and m.role in ('owner', 'admin') and m.user_id <> p_person
     and not exists (select 1 from appr);
$function$;

create or replace function public.leave_notify(
  p_users uuid[], p_event text, r public.leave_requests
)
 returns void
 language sql
 security definer
 set search_path to 'public'
as $function$
  -- Names travel in the payload: a recipient often cannot read the other
  -- person's profile.
  with names as (
    select u.id,
           coalesce(nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), u.email) as name
      from auth.users u
      left join public.user_settings s on s.user_id = u.id
     where u.id in (r.user_id, auth.uid())
  )
  insert into public.notifications (user_id, actor_id, event_type, entity_id, payload)
  select u, auth.uid(), p_event, r.id,
         jsonb_build_object(
           'org_id', r.org_id,
           'leave_type', r.leave_type, 'status', r.status, 'days', r.days,
           'start_date', r.start_date, 'end_date', r.end_date, 'person_id', r.user_id,
           'person_name', (select n.name from names n where n.id = r.user_id),
           'actor_name', (select n.name from names n where n.id = auth.uid())
         )
    from unnest(p_users) u
   where u is not null and u is distinct from auth.uid();
$function$;

-- 6. Requesting, deciding, cancelling.
create or replace function public.request_leave(
  p_org uuid,
  p_type text,
  p_start date,
  p_end date,
  p_half_start boolean default false,
  p_half_end boolean default false,
  p_note text default null,
  p_user uuid default null
)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_me uuid := auth.uid();
  v_who uuid := coalesce(p_user, auth.uid());
  v_recipients uuid[];
  v_status text;
  v_days numeric;
  r public.leave_requests;
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  if exists (select 1 from public.organizations o where o.id = p_org and o.is_personal) then
    raise exception 'Leave is only for shared organizations';
  end if;
  if not exists (select 1 from public.org_members m
                  where m.org_id = p_org and m.user_id = v_who and m.role <> 'guest') then
    raise exception 'Only organization members can take leave';
  end if;
  if v_who <> v_me and not public.is_leave_manager(p_org) then
    raise exception 'Only the leave approver or an owner/admin can record leave for someone else';
  end if;
  if v_who = v_me and not public.is_org_member(p_org, 'member') then
    raise exception 'Only organization members can take leave';
  end if;
  if p_start is null or p_end is null or p_end < p_start then
    raise exception 'The end date cannot be before the start date';
  end if;

  -- One request at a time per person, so two cannot overlap.
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || v_who::text, 0));
  if exists (select 1 from public.leave_requests lr
              where lr.org_id = p_org and lr.user_id = v_who
                and lr.status in ('pending', 'approved')
                and lr.start_date <= p_end and lr.end_date >= p_start) then
    raise exception 'This overlaps leave already requested or approved';
  end if;

  v_days := public.leave_days(p_org, p_start, p_end, p_half_start, p_half_end);
  if v_days <= 0 then raise exception 'There are no working days in this period'; end if;

  select coalesce(array_agg(x), '{}') into v_recipients from public.leave_recipients(p_org, v_who) x;
  v_status := case
    when v_who <> v_me then 'approved'                  -- recorded by a manager
    when p_type = 'sick' then 'approved'                -- recorded, not requested
    when cardinality(v_recipients) = 0 then 'approved'  -- nobody else could approve
    else 'pending'
  end;

  insert into public.leave_requests
    (org_id, user_id, leave_type, start_date, end_date, half_start, half_end, days, note,
     status, decided_by, decided_at, created_by)
  values
    (p_org, v_who, p_type, p_start, p_end, p_half_start, p_half_end, v_days, nullif(btrim(p_note), ''),
     v_status,
     case when v_status = 'approved' then v_me end,
     case when v_status = 'approved' then now() end,
     v_me)
  returning * into r;

  if v_who <> v_me then
    perform public.leave_notify(array[v_who], 'leave_decided', r);
  else
    perform public.leave_notify(v_recipients, 'leave_requested', r);
  end if;
  return r.id;
end $function$;

create or replace function public.decide_leave(p_id uuid, p_approve boolean, p_note text default null)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r public.leave_requests;
begin
  select * into r from public.leave_requests where id = p_id for update;
  if not found or not public.is_leave_manager(r.org_id) then
    raise exception 'Leave request not found';
  end if;
  if r.user_id = auth.uid() then
    raise exception 'Someone else must decide on your own leave';
  end if;
  if r.status <> 'pending' then
    raise exception 'This request has already been decided';
  end if;
  update public.leave_requests
     set status = case when p_approve then 'approved' else 'declined' end,
         decided_by = auth.uid(),
         decided_at = now(),
         decision_note = nullif(btrim(p_note), '')
   where id = p_id
  returning * into r;
  perform public.leave_notify(array[r.user_id], 'leave_decided', r);
end $function$;

create or replace function public.cancel_leave(p_id uuid, p_note text default null)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r public.leave_requests;
  v_was text;
  v_own boolean;
  v_to uuid[];
begin
  select * into r from public.leave_requests where id = p_id for update;
  if not found then raise exception 'Leave request not found'; end if;
  v_own := r.user_id = auth.uid();
  if not v_own and not public.is_leave_manager(r.org_id) then
    raise exception 'Leave request not found';
  end if;
  if r.status not in ('pending', 'approved') then
    raise exception 'Only pending or approved leave can be cancelled';
  end if;
  v_was := r.status;
  update public.leave_requests
     set status = 'cancelled',
         cancelled_by = auth.uid(),
         cancelled_at = now(),
         decision_note = coalesce(nullif(btrim(p_note), ''), decision_note)
   where id = p_id
  returning * into r;

  if v_own then
    -- Tell whoever approved it, or whoever was asked.
    v_to := case
      when v_was = 'approved' and r.decided_by is not null and r.decided_by <> r.user_id then array[r.decided_by]
      else (select coalesce(array_agg(x), '{}') from public.leave_recipients(r.org_id, r.user_id) x)
    end;
  else
    v_to := array[r.user_id];
  end if;
  perform public.leave_notify(v_to, 'leave_cancelled', r);
end $function$;

-- 7. Who is out: approved leave for every org member (no type or note);
-- the person and leave managers also see pending leave and the details.
create or replace function public.org_whos_out(p_org uuid, p_from date, p_to date)
 returns table (
   id uuid, user_id uuid, start_date date, end_date date,
   half_start boolean, half_end boolean, days numeric,
   status text, leave_type text, note text
 )
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select lr.id, lr.user_id, lr.start_date, lr.end_date, lr.half_start, lr.half_end, lr.days,
         lr.status,
         case when lr.user_id = auth.uid() or public.is_leave_manager(p_org) then lr.leave_type end,
         case when lr.user_id = auth.uid() or public.is_leave_manager(p_org) then lr.note end
    from public.leave_requests lr
   where lr.org_id = p_org
     and public.is_org_member(p_org, 'member')
     and lr.start_date <= p_to and lr.end_date >= p_from
     and (lr.status = 'approved'
          or (lr.status = 'pending' and (lr.user_id = auth.uid() or public.is_leave_manager(p_org))))
   order by lr.start_date;
$function$;

-- 8. Balances for a calendar year: one row per person and leave type.
-- Leave managers get every member (or p_user); anyone else only themselves.
create or replace function public.leave_balances(p_org uuid, p_year int, p_user uuid default null)
 returns table (
   user_id uuid, leave_type text,
   allowance numeric, carried_in numeric, taken numeric, pending numeric, available numeric
 )
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_me uuid := auth.uid();
  v_mgr boolean := public.is_leave_manager(p_org);
  v_user uuid;
  v_type text;
  v_first int;
  v_allow numeric;
  v_carry numeric;
  v_taken numeric;
  y int;
begin
  if not public.is_org_member(p_org, 'member') then return; end if;
  for v_user in
    select m.user_id from public.org_members m
     where m.org_id = p_org and m.role <> 'guest'
       and (case when v_mgr then p_user is null or m.user_id = p_user else m.user_id = v_me end)
  loop
    foreach v_type in array array['annual', 'sick', 'family', 'unpaid', 'other'] loop
      select min(a.year) into v_first from public.leave_allowances a
       where a.org_id = p_org and a.user_id = v_user and a.leave_type = v_type;

      -- Annual leave: walk the years from the first allowance, carrying the rest.
      v_carry := null;
      if v_type = 'annual' and v_first is not null and v_first < p_year then
        v_carry := 0;
        for y in v_first .. p_year - 1 loop
          select a.days into v_allow from public.leave_allowances a
           where a.org_id = p_org and a.user_id = v_user and a.leave_type = v_type and a.year <= y
           order by a.year desc limit 1;
          select coalesce(sum(public.leave_days_in_year(lr, y)), 0) into v_taken
            from public.leave_requests lr
           where lr.org_id = p_org and lr.user_id = v_user and lr.leave_type = v_type
             and lr.status = 'approved'
             and lr.start_date <= make_date(y, 12, 31) and lr.end_date >= make_date(y, 1, 1);
          v_carry := v_carry + coalesce(v_allow, 0) - v_taken;
        end loop;
      elsif v_type = 'annual' and v_first is not null then
        v_carry := 0;
      end if;

      select a.days into v_allow from public.leave_allowances a
       where a.org_id = p_org and a.user_id = v_user and a.leave_type = v_type and a.year <= p_year
       order by a.year desc limit 1;
      if not found then v_allow := null; end if;

      user_id := v_user;
      leave_type := v_type;
      allowance := v_allow;
      carried_in := v_carry;
      select coalesce(sum(public.leave_days_in_year(lr, p_year)) filter (where lr.status = 'approved'), 0),
             coalesce(sum(public.leave_days_in_year(lr, p_year)) filter (where lr.status = 'pending'), 0)
        into taken, pending
        from public.leave_requests lr
       where lr.org_id = p_org and lr.user_id = v_user and lr.leave_type = v_type
         and lr.status in ('approved', 'pending')
         and lr.start_date <= make_date(p_year, 12, 31) and lr.end_date >= make_date(p_year, 1, 1);
      available := case when v_allow is null then null
                        else v_allow + coalesce(v_carry, 0) - taken - pending end;
      return next;
    end loop;
  end loop;
end $function$;

-- 9. Function access.
revoke execute on function public.is_leave_manager(uuid) from public, anon;
revoke execute on function public.org_leave_settings(uuid) from public, anon;
revoke execute on function public.set_org_leave_settings(uuid, uuid, int[], int) from public, anon;
revoke execute on function public.leave_days(uuid, date, date, boolean, boolean) from public, anon;
revoke execute on function public.leave_days_in_year(public.leave_requests, int) from public, anon, authenticated;
revoke execute on function public.leave_recipients(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.leave_notify(uuid[], text, public.leave_requests) from public, anon, authenticated;
revoke execute on function public.set_leave_allowance(uuid, uuid, int, text, numeric) from public, anon;
revoke execute on function public.request_leave(uuid, text, date, date, boolean, boolean, text, uuid) from public, anon;
revoke execute on function public.decide_leave(uuid, boolean, text) from public, anon;
revoke execute on function public.cancel_leave(uuid, text) from public, anon;
revoke execute on function public.org_whos_out(uuid, date, date) from public, anon;
revoke execute on function public.leave_balances(uuid, int, uuid) from public, anon;

grant execute on function public.is_leave_manager(uuid) to authenticated;
grant execute on function public.org_leave_settings(uuid) to authenticated;
grant execute on function public.set_org_leave_settings(uuid, uuid, int[], int) to authenticated;
grant execute on function public.leave_days(uuid, date, date, boolean, boolean) to authenticated;
grant execute on function public.request_leave(uuid, text, date, date, boolean, boolean, text, uuid) to authenticated;
grant execute on function public.decide_leave(uuid, boolean, text) to authenticated;
grant execute on function public.cancel_leave(uuid, text) to authenticated;
grant execute on function public.org_whos_out(uuid, date, date) to authenticated;
grant execute on function public.leave_balances(uuid, int, uuid) to authenticated;
grant execute on function public.set_leave_allowance(uuid, uuid, int, text, numeric) to authenticated;


-- ---------------------------------------------------------------------
-- Tests (as real users under RLS). 2099: Mon 5 Jan, Mon 29 Dec 2098.
-- ---------------------------------------------------------------------
do $test$
declare
  out jsonb := '{}';
  O uuid := '87c72f2a-34d4-4734-b6cf-e3e41990a935';   -- CreoX
  D uuid := '20fee679-a7ad-4eee-a81e-fde5ff332366';   -- Danie, the approver
  C2 uuid; A uuid; B uuid; G uuid;
  hol uuid; ra uuid; rs uuid; rb uuid; rd uuid; rp uuid;
  n int; r text; num numeric;
  bal record;
  v_owners int;
begin
  select user_id into C2 from org_members where org_id = O and role in ('owner', 'admin') and user_id <> D order by user_id limit 1;
  select user_id into A from org_members where org_id = O and role = 'member' order by user_id limit 1;
  select user_id into B from org_members where org_id = O and role = 'member' and user_id <> A order by user_id limit 1;
  select user_id into G from org_members where org_id = O and role = 'guest' limit 1;
  select count(*) into v_owners from org_members where org_id = O and role in ('owner', 'admin');

  -- 1. settings: Danie is the approver; Mon–Fri; FY starts in March
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select (s.leave_approver_id = D)::text || ',' || s.working_days::text || ',' || s.financial_year_start_month
    into r from org_leave_settings(O) s;
  out := out || jsonb_build_object('1_settings', r);
  begin
    perform set_org_leave_settings(O, A, '{1,2,3,4,5}', 3);
    out := out || jsonb_build_object('1_member_sets', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('1_member_sets', 'blocked'); end;
  reset role;

  -- 2. day counting: a week is 5, a public holiday inside it 4, half first day 3.5
  perform set_config('request.jwt.claims', '', true);
  insert into calendar_events (org_id, kind, title, start_date, end_date)
  values (O, 'holiday', 'Dry run', '2099-03-04', '2099-03-04') returning id into hol;
  out := out || jsonb_build_object(
    '2_week', leave_days(O, '2099-03-09', '2099-03-13', false, false),
    '2_week_with_holiday', leave_days(O, '2099-03-02', '2099-03-06', false, false),
    '2_half_first', leave_days(O, '2099-03-02', '2099-03-06', true, false),
    '2_single_half', leave_days(O, '2099-03-09', '2099-03-09', false, true),
    '2_weekend', leave_days(O, '2099-03-07', '2099-03-08', false, false));

  -- 3. member A asks for annual leave: pending, 5 days; only Danie is told
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  set local role authenticated;
  ra := request_leave(O, 'annual', '2099-01-05', '2099-01-09', false, false, 'Dry run');
  select status || ',' || days into r from leave_requests where id = ra;
  out := out || jsonb_build_object('3_request', r);
  reset role;
  select count(*) into n from notifications where entity_id = ra and event_type = 'leave_requested' and user_id = D;
  out := out || jsonb_build_object('3_danie_told', n);
  select count(*) into n from notifications where entity_id = ra and user_id <> D;
  out := out || jsonb_build_object('3_others_told', n);
  select ((payload->>'person_name') is not null and (payload->>'actor_name') is not null
          and (payload->>'org_id')::uuid = O)::text into r
    from notifications where entity_id = ra and user_id = D;
  out := out || jsonb_build_object('3_payload_names', r);

  -- 4. an overlapping request and a direct insert are refused
  set local role authenticated;
  begin
    perform request_leave(O, 'annual', '2099-01-09', '2099-01-12');
    out := out || jsonb_build_object('4_overlap', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('4_overlap', 'blocked'); end;
  begin
    insert into leave_requests (org_id, user_id, leave_type, start_date, end_date, days, status)
    values (O, A, 'annual', '2099-06-01', '2099-06-01', 1, 'approved');
    out := out || jsonb_build_object('4_direct_insert', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('4_direct_insert', 'blocked'); end;
  -- ...and A cannot approve their own
  begin
    perform decide_leave(ra, true);
    out := out || jsonb_build_object('4_self_approve', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('4_self_approve', 'blocked'); end;
  reset role;

  -- 5. member B: cannot see A's request or approve it; pending leave is not "out"
  perform set_config('request.jwt.claims', json_build_object('sub', B, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from leave_requests where id = ra;
  out := out || jsonb_build_object('5_b_sees_row', n);
  select count(*) into n from org_whos_out(O, '2099-01-01', '2099-01-31') w where w.id = ra;
  out := out || jsonb_build_object('5_b_whos_out_pending', n);
  begin
    perform decide_leave(ra, true);
    out := out || jsonb_build_object('5_b_approves', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('5_b_approves', 'blocked'); end;
  reset role;

  -- 6. Danie sees and approves it; A is told
  perform set_config('request.jwt.claims', json_build_object('sub', D, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from leave_requests where id = ra;
  out := out || jsonb_build_object('6_danie_sees', n);
  perform decide_leave(ra, true, 'Enjoy');
  reset role;
  select status || ',' || (decided_by = D)::text into r from leave_requests where id = ra;
  out := out || jsonb_build_object('6_after', r);
  select count(*) into n from notifications where entity_id = ra and event_type = 'leave_decided' and user_id = A;
  out := out || jsonb_build_object('6_a_told', n);

  -- 7. now B sees A out, without the type or note
  perform set_config('request.jwt.claims', json_build_object('sub', B, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select coalesce(w.leave_type, 'hidden') || ',' || coalesce(w.note, 'hidden') into r
    from org_whos_out(O, '2099-01-01', '2099-01-31') w where w.id = ra;
  out := out || jsonb_build_object('7_b_whos_out', coalesce(r, 'missing'));
  reset role;

  -- 8. sick leave is approved at once and Danie is told
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  set local role authenticated;
  rs := request_leave(O, 'sick', '2099-02-02', '2099-02-02');
  reset role;
  select status into r from leave_requests where id = rs;
  out := out || jsonb_build_object('8_sick', r);
  select count(*) into n from notifications where entity_id = rs and user_id = D;
  out := out || jsonb_build_object('8_danie_told', n);

  -- 9. allowances: a member cannot set one; the owner can. Carry-over:
  --    A annual 2098 = 10 (nothing taken) and 2099 = 15; 5 approved + 2 pending in 2099
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    perform set_leave_allowance(O, A, 2099, 'annual', 99);
    out := out || jsonb_build_object('9_member_sets', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('9_member_sets', 'blocked'); end;
  rp := request_leave(O, 'annual', '2099-04-06', '2099-04-07');
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', D, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform set_leave_allowance(O, A, 2098, 'annual', 10);
  perform set_leave_allowance(O, A, 2099, 'annual', 15);
  select * into bal from leave_balances(O, 2099, A) b where b.leave_type = 'annual';
  out := out || jsonb_build_object('9_a_annual', concat_ws(',', bal.allowance, bal.carried_in, bal.taken, bal.pending, bal.available));
  select * into bal from leave_balances(O, 2099, A) b where b.leave_type = 'sick';
  out := out || jsonb_build_object('9_a_sick', concat_ws(',', coalesce(bal.allowance::text, 'none'), bal.taken));
  reset role;

  -- 10. a year that crosses New Year: B, recorded by Danie, 29 Dec 2098 – 2 Jan 2099
  --     (3 days in 2098, 2 in 2099); B annual 2098 = 10, none for 2099 (falls back to 10)
  perform set_config('request.jwt.claims', json_build_object('sub', D, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform set_leave_allowance(O, B, 2098, 'annual', 10);
  rb := request_leave(O, 'annual', '2098-12-29', '2099-01-02', false, false, null, B);
  select * into bal from leave_balances(O, 2099, B) b where b.leave_type = 'annual';
  out := out || jsonb_build_object('10_b_annual', concat_ws(',', bal.allowance, bal.carried_in, bal.taken, bal.available));
  reset role;
  select status into r from leave_requests where id = rb;
  out := out || jsonb_build_object('10_recorded_status', r);
  select count(*) into n from notifications where entity_id = rb and user_id = B and event_type = 'leave_decided';
  out := out || jsonb_build_object('10_b_told', n);

  -- 11. balances are private: B gets only their own rows
  perform set_config('request.jwt.claims', json_build_object('sub', B, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from leave_balances(O, 2099, A) b where b.user_id = A;
  out := out || jsonb_build_object('11_b_sees_a_balance', n);
  select count(distinct b.user_id) into n from leave_balances(O, 2099) b;
  out := out || jsonb_build_object('11_b_balance_people', n);
  select count(*) into n from leave_allowances where user_id = A;
  out := out || jsonb_build_object('11_b_sees_a_allowances', n);
  reset role;

  -- 12. Danie's own leave goes to the other owners/admins
  perform set_config('request.jwt.claims', json_build_object('sub', D, 'role', 'authenticated')::text, true);
  set local role authenticated;
  rd := request_leave(O, 'annual', '2099-05-04', '2099-05-05');
  begin
    perform decide_leave(rd, true);
    out := out || jsonb_build_object('12_danie_self_approve', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('12_danie_self_approve', 'blocked'); end;
  reset role;
  select count(*) into n from notifications where entity_id = rd and event_type = 'leave_requested';
  out := out || jsonb_build_object('12_told', n, '12_other_owners', v_owners - 1);
  -- a backup owner approves it
  perform set_config('request.jwt.claims', json_build_object('sub', C2, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform decide_leave(rd, false, 'Busy week');
  reset role;
  select status into r from leave_requests where id = rd;
  out := out || jsonb_build_object('12_backup_declined', r);

  -- 13. A cancels the approved leave; Danie (who approved it) is told
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform cancel_leave(ra);
  reset role;
  select status into r from leave_requests where id = ra;
  out := out || jsonb_build_object('13_cancelled', r);
  select count(*) into n from notifications where entity_id = ra and event_type = 'leave_cancelled' and user_id = D;
  out := out || jsonb_build_object('13_danie_told', n);
  -- cancelling twice is refused
  set local role authenticated;
  begin
    perform cancel_leave(ra);
    out := out || jsonb_build_object('13_cancel_again', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('13_cancel_again', 'blocked'); end;
  reset role;

  -- 14. B cannot cancel A's leave
  perform set_config('request.jwt.claims', json_build_object('sub', B, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    perform cancel_leave(rp);
    out := out || jsonb_build_object('14_b_cancels_a', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('14_b_cancels_a', 'blocked'); end;
  reset role;

  -- 15. a guest cannot request leave or see who is out
  if G is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', G, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      perform request_leave(O, 'annual', '2099-07-06', '2099-07-06');
      out := out || jsonb_build_object('15_guest_request', 'allowed (bad)');
    exception when others then out := out || jsonb_build_object('15_guest_request', 'blocked'); end;
    select count(*) into n from org_whos_out(O, '2098-01-01', '2099-12-31');
    out := out || jsonb_build_object('15_guest_whos_out', n);
    reset role;
  end if;

  -- 16. anon has no access
  set local role anon;
  begin
    perform 1 from leave_requests;
    out := out || jsonb_build_object('16_anon', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('16_anon', 'blocked'); end;
  reset role;

  raise exception 'DRYRUN %', out;
end
$test$;

-- Expected:
--   1_settings "true,{1,2,3,4,5},3", 1_member_sets "blocked"
--   2_week 5.0, 2_week_with_holiday 4.0, 2_half_first 3.5, 2_single_half 0.5, 2_weekend 0.0
--   3_request "pending,5.0", 3_danie_told 1, 3_others_told 0, 3_payload_names "true"
--   4_overlap "blocked", 4_direct_insert "blocked", 4_self_approve "blocked"
--   5_b_sees_row 0, 5_b_whos_out_pending 0, 5_b_approves "blocked"
--   6_danie_sees 1, 6_after "approved,true", 6_a_told 1
--   7_b_whos_out "hidden,hidden"
--   8_sick "approved", 8_danie_told 1
--   9_member_sets "blocked", 9_a_annual "15.0,10.0,5.0,2.0,18.0", 9_a_sick "none,1.0"
--   10_b_annual "10.0,7.0,2.0,15.0", 10_recorded_status "approved", 10_b_told 1
--   11_b_sees_a_balance 0, 11_b_balance_people 1, 11_b_sees_a_allowances 0
--   12_told = 12_other_owners, 12_danie_self_approve "blocked", 12_backup_declined "declined"
--   13_cancelled "cancelled", 13_danie_told 1, 13_cancel_again "blocked"
--   14_b_cancels_a "blocked"
--   15_guest_request "blocked", 15_guest_whos_out 0
--   16_anon "blocked"
