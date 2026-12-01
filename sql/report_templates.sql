-- ALREADY APPLIED (checked 2026-11-29): report_templates is live, so this no longer runs.
-- =====================================================================
-- Time report templates, shared within an organization.
--
-- A template is a Reports page layout only (columns, order, grouping,
-- subtotals, sorting) as JSON; never the filters or the date range, so one
-- template serves every period. The frontend validates and migrates the JSON
-- (lib/reportLayout normalizeLayout), so the database only stores it.
--
--   org member+ : sees and uses every template of the org, saves new ones.
--   creator     : renames, overwrites and deletes their own.
--   org admin+  : renames, overwrites and deletes any of the org's.
--   guest       : none (guests only see their own projects' entries).
--
-- org_id and created_by cannot change after insert (column grants below).
--
-- Requires organizations.sql. Run once in the Supabase SQL editor;
-- report_templates_dryrun.sql checks it first without changing anything.
-- =====================================================================

begin;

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

-- The unique constraint covers listing by org; this covers the FK cascade
-- from auth.users.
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

commit;
