-- =====================================================================
-- Leave notifications carry names and the org (follow-up to leave.sql).
-- The person's and the actor's names travel in the payload, because the
-- recipient often cannot read the other person's profile; org_id lets the
-- bell open the right organization's Calendar. Same signature, so grants
-- (execute revoked from authenticated) stay as leave.sql set them.
-- =====================================================================
begin;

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

commit;
