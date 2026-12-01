-- =====================================================================
-- SA public holidays as an org switch, and leave that recounts itself.
--
-- 1. organizations.sa_public_holidays: when an owner/admin switches it on,
--    set_org_sa_holidays() fills in the South African public holidays from
--    5 years back to 30 years ahead, so nobody has to remember each year.
--    Holiday rows already on the calendar on those dates are adopted, not
--    duplicated. The rows stay ordinary calendar rows: admins can still
--    rename or delete one (e.g. when a holiday is moved by proclamation).
--    Switching it off deletes the rows the switch made or adopted.
--    calendar_events.auto_holiday marks those rows; clients can read it but
--    not set it (no insert/update grant).
--
-- 2. A leave request stores its day count when it is made. When an org
--    holiday or closure is added, moved or removed, or the org's working
--    days change, pending and approved leave over those dates is recounted.
--    Leave that ends up with 0 days (every day is now a holiday) is
--    cancelled. Danie's 14 Dec – 3 Jan request was saved as 13 days before
--    1 Jan 2027 was on the calendar; the one-off recount at the end fixes it
--    (and any other stale count) to 12.
--
-- Requires calendar_events.sql and leave.sql. Run once in the Supabase SQL
-- editor; sa_holidays_switch_dryrun.sql checks it first without changing
-- anything.
-- =====================================================================

begin;

alter table public.organizations
  add column sa_public_holidays boolean not null default false;

alter table public.calendar_events
  add column auto_holiday boolean not null default false;

-- calendar_events has column-level grants; PostgREST's select=* needs every
-- column readable. No insert/update grant: only set_org_sa_holidays sets it.
grant select (auto_holiday) on public.calendar_events to authenticated;

-- ---------------------------------------------------------------------
-- Easter Sunday (Gregorian; anonymous algorithm, a.k.a. Meeus/Jones/
-- Butcher). Mirrors easterSunday() in the frontend's former saHolidays.ts.
-- ---------------------------------------------------------------------
create or replace function public.easter_sunday(p_year int)
 returns date
 language plpgsql
 immutable
 set search_path to 'public'
as $function$
declare
  a int := p_year % 19;
  b int := p_year / 100;
  c int := p_year % 100;
  d int := b / 4;
  e int := b % 4;
  f int := (b + 8) / 25;
  g int := (b - f + 1) / 3;
  h int := (19 * a + b - d - g + 15) % 30;
  i int := c / 4;
  k int := c % 4;
  l int := (32 + 2 * e + 2 * i - h - k) % 7;
  m int := (a + 11 * h + 22 * l) / 451;
begin
  return make_date(p_year, (h + l - 7 * m + 114) / 31, ((h + l - 7 * m + 114) % 31) + 1);
end $function$;

-- ---------------------------------------------------------------------
-- South African public holidays (Public Holidays Act 36 of 1994) of a
-- year. A holiday on a Sunday makes the next free day (normally the
-- Monday) a holiday too. One-off days (elections) are not included.
-- ---------------------------------------------------------------------
create or replace function public.sa_public_holidays(p_year int)
 returns table(holiday_date date, title text)
 language plpgsql
 immutable
 set search_path to 'public'
as $function$
declare
  v_easter date := public.easter_sunday(p_year);
  v_dates date[];
  v_titles text[];
  v_taken date[];
  d date;
  n int;
begin
  v_dates := array[
    make_date(p_year, 1, 1), make_date(p_year, 3, 21), v_easter - 2, v_easter + 1,
    make_date(p_year, 4, 27), make_date(p_year, 5, 1), make_date(p_year, 6, 16),
    make_date(p_year, 8, 9), make_date(p_year, 9, 24), make_date(p_year, 12, 16),
    make_date(p_year, 12, 25), make_date(p_year, 12, 26)];
  v_titles := array[
    'New Year’s Day', 'Human Rights Day', 'Good Friday', 'Family Day',
    'Freedom Day', 'Workers’ Day', 'Youth Day',
    'National Women’s Day', 'Heritage Day', 'Day of Reconciliation',
    'Christmas Day', 'Day of Goodwill'];
  v_taken := v_dates;

  for n in 1 .. array_length(v_dates, 1) loop
    holiday_date := v_dates[n];
    title := v_titles[n];
    return next;
  end loop;

  for n in 1 .. array_length(v_dates, 1) loop
    continue when extract(isodow from v_dates[n]) <> 7;
    d := v_dates[n] + 1;
    while d = any (v_taken) loop d := d + 1; end loop;
    v_taken := v_taken || d;
    holiday_date := d;
    title := v_titles[n] || ' (Monday after)';
    return next;
  end loop;
end $function$;

-- ---------------------------------------------------------------------
-- Recount pending/approved leave of an org that overlaps [p_from, p_to]
-- (null = open-ended). Internal: called by the trigger and RPCs below.
-- ---------------------------------------------------------------------
create or replace function public.recount_leave(p_org uuid, p_from date, p_to date)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r public.leave_requests;
  v numeric;
begin
  -- The org is being deleted (its rows cascade): nothing to recount.
  if not exists (select 1 from public.organizations o where o.id = p_org) then
    return;
  end if;
  for r in
    select * from public.leave_requests lr
     where lr.org_id = p_org
       and lr.status in ('pending', 'approved')
       and (p_from is null or lr.end_date >= p_from)
       and (p_to is null or lr.start_date <= p_to)
     for update
  loop
    v := public.leave_days(r.org_id, r.start_date, r.end_date, r.half_start, r.half_end);
    if v = 0 then
      update public.leave_requests
         set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(),
             decision_note = coalesce(decision_note, 'Cancelled automatically: every day of it is now a holiday or closure.')
       where id = r.id;
    elsif v <> r.days then
      update public.leave_requests set days = v where id = r.id;
    end if;
  end loop;
end $function$;

revoke all on function public.recount_leave(uuid, date, date) from public, anon, authenticated;

create or replace function public.calendar_events_recount_leave()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if tg_op = 'UPDATE'
     and old.kind = new.kind
     and old.start_date = new.start_date and old.end_date = new.end_date
     and old.project_id is not distinct from new.project_id then
    return null;  -- a rename or note: the days are the same
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.project_id is null and old.kind in ('holiday', 'closure') then
    perform public.recount_leave(old.org_id, old.start_date, old.end_date);
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.project_id is null and new.kind in ('holiday', 'closure') then
    perform public.recount_leave(new.org_id, new.start_date, new.end_date);
  end if;
  return null;
end $function$;

revoke all on function public.calendar_events_recount_leave() from public, anon, authenticated;

create trigger calendar_events_recount_leave
  after insert or update or delete on public.calendar_events
  for each row execute function public.calendar_events_recount_leave();

-- ---------------------------------------------------------------------
-- The switch. Owners/admins only.
-- ---------------------------------------------------------------------
create or replace function public.set_org_sa_holidays(p_org uuid, p_on boolean)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  y0 int := extract(year from current_date)::int - 5;
  y1 int := extract(year from current_date)::int + 30;
begin
  if not public.is_org_member(p_org, 'admin') then
    raise exception 'Only organization owners and admins can change public holidays';
  end if;

  update public.organizations set sa_public_holidays = p_on where id = p_org;

  if not p_on then
    delete from public.calendar_events
     where org_id = p_org and project_id is null and auto_holiday;
    return;
  end if;

  -- Adopt one-day holidays already on those dates (added by hand earlier).
  update public.calendar_events e
     set auto_holiday = true
    from generate_series(y0, y1) y
    cross join lateral public.sa_public_holidays(y) h
   where e.org_id = p_org and e.project_id is null and e.kind = 'holiday'
     and e.start_date = h.holiday_date and e.end_date = h.holiday_date
     and not e.auto_holiday;

  -- Add the rest, skipping dates an org holiday already covers.
  insert into public.calendar_events (org_id, project_id, kind, title, start_date, end_date, auto_holiday)
  select p_org, null, 'holiday', h.title, h.holiday_date, h.holiday_date, true
    from generate_series(y0, y1) y
    cross join lateral public.sa_public_holidays(y) h
   where not exists (
     select 1 from public.calendar_events e
      where e.org_id = p_org and e.project_id is null and e.kind = 'holiday'
        and h.holiday_date between e.start_date and e.end_date
   );
end $function$;

revoke all on function public.set_org_sa_holidays(uuid, boolean) from public, anon;
grant execute on function public.set_org_sa_holidays(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- Changing the org's working days changes every leave count too.
-- (Same body as leave.sql plus the recount.)
-- ---------------------------------------------------------------------
create or replace function public.set_org_leave_settings(
  p_org uuid, p_approver uuid, p_working_days integer[], p_financial_year_start_month integer
)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_old int[];
  v_new int[];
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
  select o.working_days into v_old from public.organizations o where o.id = p_org;
  v_new := (select array_agg(distinct d order by d) from unnest(p_working_days) d);
  update public.organizations
     set leave_approver_id = p_approver,
         working_days = v_new,
         financial_year_start_month = p_financial_year_start_month
   where id = p_org;
  if v_old is distinct from v_new then
    perform public.recount_leave(p_org, null, null);
  end if;
end $function$;

-- ---------------------------------------------------------------------
-- One-off: bring every stored count up to date with today's calendar.
-- ---------------------------------------------------------------------
select public.recount_leave(o.id, null, null) from public.organizations o;

commit;
