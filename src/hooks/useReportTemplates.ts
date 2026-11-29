import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useCurrentOrg } from '@/lib/currentOrg';
import type { ReportLayout } from '@/lib/reportLayout';
import type { ReportTemplate } from '@/types/db';

/** The report_templates table from sql/report_templates.sql is not on the database yet. */
export class TemplatesSetupMissingError extends Error {}

// PostgREST: table not in the schema cache.
const UNDEFINED_TABLE = 'PGRST205';

export const reportTemplatesKey = (orgId: string) => ['report_templates', orgId] as const;

function check(error: { code?: string; message: string } | null): void {
  if (!error) return;
  if (error.code === UNDEFINED_TABLE || error.code === '42P01') throw new TemplatesSetupMissingError(error.message);
  throw error;
}

// The current organization's templates, by name. Guests get none (RLS).
export function useReportTemplates() {
  const { org } = useCurrentOrg();
  return useQuery({
    queryKey: reportTemplatesKey(org.id),
    retry: (n, e) => !(e instanceof TemplatesSetupMissingError) && n < 2,
    queryFn: async (): Promise<ReportTemplate[]> => {
      const { data, error } = await supabase
        .from('report_templates')
        .select('*')
        .eq('org_id', org.id)
        .order('name', { ascending: true });
      check(error);
      return (data ?? []) as ReportTemplate[];
    },
  });
}

export function useSaveReportTemplate() {
  const { org } = useCurrentOrg();
  const qc = useQueryClient();
  return useMutation({
    // With an id: overwrite that template's layout. Without: a new one.
    mutationFn: async (v: { id?: string; name?: string; layout: ReportLayout }): Promise<ReportTemplate> => {
      const q = v.id
        ? supabase.from('report_templates').update({ layout: v.layout }).eq('id', v.id)
        : supabase.from('report_templates').insert({ org_id: org.id, name: v.name!.trim(), layout: v.layout });
      const { data, error } = await q.select('*').single();
      check(error);
      return data as ReportTemplate;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: reportTemplatesKey(org.id) }),
  });
}

export function useDeleteReportTemplate() {
  const { org } = useCurrentOrg();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('report_templates').delete().eq('id', id);
      check(error);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: reportTemplatesKey(org.id) }),
  });
}
