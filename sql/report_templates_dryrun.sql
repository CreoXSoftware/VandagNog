-- ALREADY APPLIED (checked 2026-11-29): report_templates is live, so this no longer runs.
-- =====================================================================
-- DRY RUN for report_templates.sql — changes NOTHING.
-- Runs the migration, then exercises saving, sharing, overwriting and
-- deleting templates as real users under RLS, then raises an exception so
-- everything rolls back. The result is the error text "DRYRUN {...}";
-- expected values are at the bottom.
-- Generated from report_templates.sql; re-generate if that file changes.
-- =====================================================================

create table public.report_templates (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations(id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 80),
  layout     jsonb not null check (jsonb_typeof(layout) = 'object'),
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name)
);

create index report_templates_created_by_idx on public.report_templates (created_by);

create trigger report_templates_touch
  before update on public.report_templates
  for each row execute function public.touch_updated_at();

alter table public.report_templates enable row level security;

create policy report_templates_select on public.report_templates
  for select to authenticated
  using ((select public.is_org_member(org_id, 'member')));

create policy report_templates_insert on public.report_templates
  for insert to authenticated
  with check (created_by = (select auth.uid()) and (select public.is_org_member(org_id, 'member')));

create policy report_templates_update on public.report_templates
  for update to authenticated
  using (
    (select public.is_org_member(org_id, 'member'))
    and (created_by = (select auth.uid()) or (select public.is_org_member(org_id, 'admin')))
  )
  with check ((select public.is_org_member(org_id, 'member')));

create policy report_templates_delete on public.report_templates
  for delete to authenticated
  using (
    (select public.is_org_member(org_id, 'member'))
    and (created_by = (select auth.uid()) or (select public.is_org_member(org_id, 'admin')))
  );

revoke all on public.report_templates from public, anon, authenticated;
grant select, delete on public.report_templates to authenticated;
grant insert (org_id, name, layout) on public.report_templates to authenticated;
grant update (name, layout) on public.report_templates to authenticated;


do $test$
declare
  O  uuid;  -- a shared org with two members and an owner/admin
  A  uuid;  -- member who saves the template
  B  uuid;  -- another member
  C  uuid;  -- owner/admin of the org
  G  uuid;  -- guest of the org (may be null)
  X  uuid;  -- someone outside the org (may be null)
  tpl uuid;
  out jsonb := '{}'::jsonb;
  n int; r text;
begin
  select m.org_id into O from org_members m join organizations o on o.id = m.org_id
   where not o.is_personal
   group by m.org_id
  having count(*) filter (where m.role = 'member') >= 2
     and count(*) filter (where m.role in ('owner', 'admin')) >= 1
   limit 1;
  select user_id into A from org_members where org_id = O and role = 'member' order by user_id limit 1;
  select user_id into B from org_members where org_id = O and role = 'member' and user_id <> A order by user_id limit 1;
  select user_id into C from org_members where org_id = O and role in ('owner', 'admin') limit 1;
  select user_id into G from org_members where org_id = O and role = 'guest' limit 1;
  select id into X from auth.users u
   where not exists (select 1 from org_members m where m.org_id = O and m.user_id = u.id) limit 1;
  out := out || jsonb_build_object('0_have_guest', G is not null, '0_have_outsider', X is not null);

  -- 1. member A saves a template; it is theirs
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into report_templates (org_id, name, layout) values (O, 'Dry run template', '{"version":1}')
  returning id into tpl;
  select case when created_by = A then 'mine' else 'other (bad)' end into r from report_templates where id = tpl;
  out := out || jsonb_build_object('1_saved', r);

  -- 2. the same name twice in one org is refused
  begin
    insert into report_templates (org_id, name, layout) values (O, 'Dry run template', '{}');
    out := out || jsonb_build_object('2_duplicate', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('2_duplicate', 'blocked'); end;

  -- 3. a layout that is not an object is refused
  begin
    insert into report_templates (org_id, name, layout) values (O, 'Dry run array', '[]');
    out := out || jsonb_build_object('3_not_object', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('3_not_object', 'blocked'); end;

  -- 4. cannot save in another person's name
  begin
    insert into report_templates (org_id, name, layout, created_by) values (O, 'Dry run forged', '{}', B);
    out := out || jsonb_build_object('4_forge_creator', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('4_forge_creator', 'blocked'); end;

  -- 5. cannot move it to another org
  begin
    update report_templates set org_id = gen_random_uuid() where id = tpl;
    out := out || jsonb_build_object('5_move_org', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('5_move_org', 'blocked'); end;
  reset role;

  -- 6. member B sees it but cannot overwrite or delete it
  perform set_config('request.jwt.claims', json_build_object('sub', B, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from report_templates where id = tpl;
  out := out || jsonb_build_object('6_other_member_sees', n);
  update report_templates set layout = '{"version":1,"hacked":true}' where id = tpl;
  delete from report_templates where id = tpl;
  reset role;
  select case when layout ? 'hacked' then 'changed (bad)' else 'unchanged' end into r from report_templates where id = tpl;
  out := out || jsonb_build_object('6_other_member_edit', coalesce(r, 'deleted (bad)'));

  -- 7. ...but can save a copy under their own name
  set local role authenticated;
  insert into report_templates (org_id, name, layout)
  select org_id, 'Dry run copy', layout from report_templates where id = tpl;
  select count(*) into n from report_templates where org_id = O and name = 'Dry run copy' and created_by = B;
  out := out || jsonb_build_object('7_save_as', n);
  reset role;

  -- 8. the org owner/admin can rename it
  perform set_config('request.jwt.claims', json_build_object('sub', C, 'role', 'authenticated')::text, true);
  set local role authenticated;
  update report_templates set name = 'Dry run renamed' where id = tpl;
  select name into r from report_templates where id = tpl;
  out := out || jsonb_build_object('8_admin_rename', r);
  reset role;

  -- 9. a guest of the org sees nothing and cannot save
  if G is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', G, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from report_templates where org_id = O;
    out := out || jsonb_build_object('9_guest_sees', n);
    begin
      insert into report_templates (org_id, name, layout) values (O, 'Dry run guest', '{}');
      out := out || jsonb_build_object('9_guest_save', 'allowed (bad)');
    exception when others then out := out || jsonb_build_object('9_guest_save', 'blocked'); end;
    reset role;
  end if;

  -- 10. someone outside the org sees nothing and cannot save into it
  if X is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', X, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from report_templates where org_id = O;
    out := out || jsonb_build_object('10_outsider_sees', n);
    begin
      insert into report_templates (org_id, name, layout) values (O, 'Dry run outsider', '{}');
      out := out || jsonb_build_object('10_outsider_save', 'allowed (bad)');
    exception when others then out := out || jsonb_build_object('10_outsider_save', 'blocked'); end;
    reset role;
  end if;

  -- 11. the creator overwrites, then deletes their own
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  set local role authenticated;
  update report_templates set layout = '{"version":1,"v":2}' where id = tpl;
  select layout->>'v' into r from report_templates where id = tpl;
  out := out || jsonb_build_object('11_creator_overwrite', r);
  delete from report_templates where id = tpl;
  select count(*) into n from report_templates where id = tpl;
  out := out || jsonb_build_object('11_creator_delete_left', n);
  reset role;

  -- 12. the admin deletes the copy B made
  perform set_config('request.jwt.claims', json_build_object('sub', C, 'role', 'authenticated')::text, true);
  set local role authenticated;
  delete from report_templates where org_id = O and name = 'Dry run copy';
  select count(*) into n from report_templates where org_id = O and name = 'Dry run copy';
  out := out || jsonb_build_object('12_admin_delete_left', n);
  reset role;

  -- 13. anon has no access at all
  set local role anon;
  begin
    perform 1 from report_templates;
    out := out || jsonb_build_object('13_anon', 'allowed (bad)');
  exception when others then out := out || jsonb_build_object('13_anon', 'blocked'); end;
  reset role;

  raise exception 'DRYRUN %', out;
end
$test$;

-- Expected:
--   0_have_guest true, 0_have_outsider true (9_* / 10_* are skipped when false)
--   1_saved "mine", 2_duplicate "blocked", 3_not_object "blocked"
--   4_forge_creator "blocked", 5_move_org "blocked"
--   6_other_member_sees 1, 6_other_member_edit "unchanged", 7_save_as 1
--   8_admin_rename "Dry run renamed"
--   9_guest_sees 0, 9_guest_save "blocked"
--   10_outsider_sees 0, 10_outsider_save "blocked"
--   11_creator_overwrite "2", 11_creator_delete_left 0
--   12_admin_delete_left 0, 13_anon "blocked"
