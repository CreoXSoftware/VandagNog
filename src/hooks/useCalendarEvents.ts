import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { leaveKey } from '@/hooks/useLeave';
import type { CalendarEvent, CalendarEventKind } from '@/types/db';

// calendar_events: org holidays/closures/events (project_id null) and project
// closures/events. RLS decides what each person sees and may change:
// org rows — owners/admins write, members read (guests: holidays and closures
// only); project rows — project editors write, viewers read.

export const calendarEventsKey = ['calendar_events'] as const;

/** Org rows and the visible project rows of an org, overlapping [from, to]. */
export function useOrgCalendarEvents(orgId: string | undefined, from: string, to: string) {
  return useQuery({
    queryKey: [...calendarEventsKey, 'org', orgId, from, to],
    enabled: !!orgId,
    queryFn: async (): Promise<CalendarEvent[]> => {
      const { data, error } = await supabase
        .from('calendar_events')
        .select('*')
        .eq('org_id', orgId!)
        .lte('start_date', to)
        .gte('end_date', from)
        .order('start_date', { ascending: true });
      if (error) throw error;
      return (data ?? []) as CalendarEvent[];
    },
  });
}

/** A project's own rows plus its org's rows (all dates). */
export function useProjectCalendarEvents(projectId: string | undefined, orgId: string | undefined) {
  return useQuery({
    queryKey: [...calendarEventsKey, 'project', projectId],
    enabled: !!projectId && !!orgId,
    queryFn: async (): Promise<CalendarEvent[]> => {
      const { data, error } = await supabase
        .from('calendar_events')
        .select('*')
        .eq('org_id', orgId!)
        .or(`project_id.eq.${projectId},project_id.is.null`)
        .order('start_date', { ascending: true });
      if (error) throw error;
      return (data ?? []) as CalendarEvent[];
    },
  });
}

/**
 * A holiday or closure changes the schedule calendar of one project or of
 * every project in the org, so refresh everything that is built on one.
 */
export function invalidateCalendars(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: calendarEventsKey });
  qc.invalidateQueries({ queryKey: ['non_working_days'] });
  qc.invalidateQueries({ queryKey: ['tasks', 'global'] });
  qc.invalidateQueries({ queryKey: ['workload', 'data'] });
}

export interface CalendarEventInput {
  org_id: string;
  project_id: string | null;
  user_id?: string | null;
  kind: CalendarEventKind;
  title: string;
  notes?: string | null;
  start_date: string;
  end_date: string;
}

export function useCreateCalendarEvents() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (rows: CalendarEventInput[]) => {
      if (rows.length === 0) return;
      const { error } = await supabase.from('calendar_events').insert(rows);
      if (error) throw error;
    },
    onSuccess: () => invalidateCalendars(qc),
  });
}

export function useUpdateCalendarEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      id: string;
      patch: Partial<Pick<CalendarEvent, 'kind' | 'title' | 'notes' | 'start_date' | 'end_date' | 'user_id'>>;
    }) => {
      const { error } = await supabase.from('calendar_events').update(input.patch).eq('id', input.id);
      if (error) throw error;
    },
    onSuccess: () => invalidateCalendars(qc),
  });
}

export function useDeleteCalendarEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('calendar_events').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => invalidateCalendars(qc),
  });
}

/**
 * The org's "SA public holidays" switch (owners/admins read it; the org row is
 * admin-only). On, the server keeps the holidays filled in for years ahead.
 */
export function useOrgSaHolidays(orgId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...calendarEventsKey, 'sa_switch', orgId],
    enabled: !!orgId && enabled,
    queryFn: async (): Promise<boolean> => {
      const { data, error } = await supabase
        .from('organizations')
        .select('sa_public_holidays')
        .eq('id', orgId!)
        .maybeSingle();
      if (error) throw error;
      return !!(data as { sa_public_holidays?: boolean } | null)?.sa_public_holidays;
    },
  });
}

/** Holidays change leave counts too (the server recounts), so refresh leave. */
export function useSetOrgSaHolidays() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orgId: string; on: boolean }) => {
      const { error } = await supabase.rpc('set_org_sa_holidays', { p_org: input.orgId, p_on: input.on });
      if (error) throw error;
    },
    onSuccess: () => {
      invalidateCalendars(qc);
      qc.invalidateQueries({ queryKey: leaveKey });
    },
  });
}
