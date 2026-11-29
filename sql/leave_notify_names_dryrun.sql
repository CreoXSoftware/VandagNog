-- =====================================================================
-- DRY RUN for leave_notify_names.sql — changes NOTHING.
-- Replaces leave_notify, has a CreoX member request leave, checks the
-- notification Danie gets, then raises so everything rolls back.
-- =====================================================================

create or replace function public.leave_notify(
  p_users uuid[], p_event text, r public.leave_requests
)
 returns void
 language sql
 security definer
 set search_path to 'public'
as $function$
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

do $test$
declare
  out jsonb := '{}';
  O uuid := '87c72f2a-34d4-4734-b6cf-e3e41990a935';   -- CreoX
  D uuid := '20fee679-a7ad-4eee-a81e-fde5ff332366';   -- Danie, the approver
  A uuid;
  ra uuid;
  p jsonb;
  n int;
begin
  select user_id into A from org_members where org_id = O and role = 'member' order by user_id limit 1;

  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  set local role authenticated;
  ra := request_leave(O, 'annual', '2099-01-05', '2099-01-09', false, false, 'Dry run');
  -- authenticated still may not call leave_notify directly
  begin
    perform leave_notify(array[A], 'leave_decided', (select lr from leave_requests lr where lr.id = ra));
    out := out || jsonb_build_object('direct_call', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('direct_call', 'blocked'); end;
  reset role;

  select count(*) into n from notifications where entity_id = ra;
  select payload into p from notifications where entity_id = ra and user_id = D;
  out := out || jsonb_build_object(
    'told', n,
    'org_ok', (p->>'org_id')::uuid = O,
    'person_name', p->>'person_name',
    'actor_is_person', p->>'actor_name' = p->>'person_name',
    'days', p->'days');

  raise exception 'DRYRUN %', out;
end
$test$;

-- Expected: direct_call "blocked", told 1, org_ok true, person_name = the
-- member's name (or email), actor_is_person true, days 5.0
