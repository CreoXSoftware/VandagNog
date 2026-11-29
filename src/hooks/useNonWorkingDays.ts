import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import type { BlockingRange } from '@/types/db';

// The ranges that block one project's schedule: its own closures, org
// closures, and org public holidays when the project follows them. Read from
// project_blocking_ranges — the same function the server's non_working_dates()
// uses for snapping and rescheduling, so client and server cannot drift.
// Edited through useCalendarEvents; this is read-only.

export const nonWorkingDaysKey = (projectId: string) =>
  ['non_working_days', projectId] as const;

/** Blocking ranges of many projects at once. */
export async function fetchBlockingRanges(projectIds: string[]): Promise<BlockingRange[]> {
  if (projectIds.length === 0) return [];
  const { data, error } = await supabase.rpc('project_blocking_ranges', { p_project_ids: projectIds });
  if (error) throw error;
  return (data ?? []) as BlockingRange[];
}

export function useNonWorkingDays(projectId: string | undefined) {
  return useQuery({
    queryKey: projectId ? nonWorkingDaysKey(projectId) : ['non_working_days', 'none'],
    enabled: !!projectId,
    queryFn: () => fetchBlockingRanges(projectId ? [projectId] : []),
  });
}
