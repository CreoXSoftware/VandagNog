-- =====================================================================
-- Retire non_working_days. Run AFTER calendar_events.sql and once the new
-- frontend (which only uses calendar_events) is live everywhere.
--
-- Copies any rows an old client added after calendar_events.sql ran (same
-- ids, so nothing is copied twice), then drops the table. Nothing reads it
-- any more: non_working_dates() goes through project_blocking_ranges().
-- =====================================================================

begin;

insert into public.calendar_events
  (id, org_id, project_id, kind, title, start_date, end_date, created_by, created_at)
select n.id, p.org_id, n.project_id, 'closure',
       coalesce(left(nullif(btrim(n.reason), ''), 120), 'Non-working day'),
       n.start_date, n.end_date, n.created_by, n.created_at
  from public.non_working_days n
  join public.projects p on p.id = n.project_id
 where not exists (select 1 from public.calendar_events e where e.id = n.id);

drop table public.non_working_days;

commit;
