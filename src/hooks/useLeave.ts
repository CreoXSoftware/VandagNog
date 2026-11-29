import { useEffect, useMemo } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { notificationsKey } from '@/hooks/useNotifications';
import type {
  LeaveAllowance,
  LeaveBalance,
  LeaveRequest,
  LeaveType,
  OrgLeaveSettings,
  WhosOut,
} from '@/types/db';

// Leave (sql/leave.sql). Requests are read from leave_requests (RLS: my own,
// or everyone's for a leave manager) and written only through RPCs, which
// check who may do what and send the bell notifications. Who is out comes
// from org_whos_out, which hides the type and note from ordinary members.

export const leaveKey = ['leave'] as const;

export function invalidateLeave(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: leaveKey });
}

const num = (v: unknown): number => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

// ---- Settings ---------------------------------------------------------------

export function useOrgLeaveSettings(orgId: string | undefined) {
  return useQuery({
    queryKey: [...leaveKey, 'settings', orgId],
    enabled: !!orgId,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<OrgLeaveSettings | null> => {
      const { data, error } = await supabase.rpc('org_leave_settings', { p_org: orgId });
      if (error) throw error;
      const row = (data as OrgLeaveSettings[] | null)?.[0];
      return row ?? null;
    },
  });
}

export function useSetOrgLeaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orgId: string;
      approverId: string | null;
      workingDays: number[];
      fyStartMonth: number;
    }) => {
      const { error } = await supabase.rpc('set_org_leave_settings', {
        p_org: input.orgId,
        p_approver: input.approverId,
        p_working_days: input.workingDays,
        p_financial_year_start_month: input.fyStartMonth,
      });
      if (error) throw error;
    },
    onSuccess: () => invalidateLeave(qc),
  });
}

/**
 * May I approve, decline and cancel other people's leave and see their
 * balances? Owners/admins always; the named approver while they are in the
 * org. Mirrors is_leave_manager() on the server.
 */
export function useIsLeaveManager(
  orgId: string | undefined,
  isAdmin: boolean,
  userId: string | undefined,
): boolean {
  const { data: settings } = useOrgLeaveSettings(orgId);
  return isAdmin || (!!userId && settings?.leave_approver_id === userId);
}

// ---- Reading ----------------------------------------------------------------

function mapWhosOut(r: Record<string, unknown>): WhosOut {
  return { ...(r as unknown as WhosOut), days: num(r.days) };
}

function mapRequest(r: Record<string, unknown>): LeaveRequest {
  return { ...(r as unknown as LeaveRequest), days: num(r.days) };
}

/** Leave overlapping [from, to] that I may see (see org_whos_out). */
export function useWhosOut(orgId: string | undefined, from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: [...leaveKey, 'whos_out', orgId, from, to],
    enabled: !!orgId && enabled && !!from && !!to,
    queryFn: async (): Promise<WhosOut[]> => {
      const { data, error } = await supabase.rpc('org_whos_out', { p_org: orgId, p_from: from, p_to: to });
      if (error) throw error;
      return ((data ?? []) as Record<string, unknown>[]).map(mapWhosOut);
    },
  });
}

/** Whose leave falls on which day: user id → their leave rows. */
export function useLeaveByUser(orgId: string | undefined, from: string, to: string, enabled = true) {
  const q = useWhosOut(orgId, from, to, enabled);
  const byUser = useMemo(() => {
    const m = new Map<string, WhosOut[]>();
    for (const r of q.data ?? []) {
      const arr = m.get(r.user_id);
      if (arr) arr.push(r);
      else m.set(r.user_id, [r]);
    }
    return m;
  }, [q.data]);
  return { ...q, byUser };
}

/** The leave row covering `day` (YYYY-MM-DD) for a person, if any. */
export function leaveOn(byUser: Map<string, WhosOut[]>, userId: string | null | undefined, day: string) {
  if (!userId) return undefined;
  return byUser.get(userId)?.find((r) => r.start_date <= day && r.end_date >= day);
}

/** Leave of a person overlapping [from, to]. */
export function leaveOverlapping(
  byUser: Map<string, WhosOut[]>,
  userId: string | null | undefined,
  from: string,
  to: string,
): WhosOut[] {
  if (!userId) return [];
  return (byUser.get(userId) ?? []).filter((r) => r.start_date <= to && r.end_date >= from);
}

/** Requests I can read in an org (mine, or everyone's when I manage leave). */
export function useLeaveRequests(
  orgId: string | undefined,
  opts: { userId?: string; status?: LeaveRequest['status'][]; from?: string; to?: string } = {},
) {
  return useQuery({
    queryKey: [...leaveKey, 'requests', orgId, opts.userId ?? null, opts.status?.join(',') ?? null, opts.from ?? null, opts.to ?? null],
    enabled: !!orgId,
    queryFn: async (): Promise<LeaveRequest[]> => {
      let q = supabase.from('leave_requests').select('*').eq('org_id', orgId!);
      if (opts.userId) q = q.eq('user_id', opts.userId);
      if (opts.status?.length) q = q.in('status', opts.status);
      if (opts.from) q = q.gte('end_date', opts.from);
      if (opts.to) q = q.lte('start_date', opts.to);
      const { data, error } = await q.order('start_date', { ascending: false }).limit(500);
      if (error) throw error;
      return ((data ?? []) as Record<string, unknown>[]).map(mapRequest);
    },
  });
}

/** One request by id (null if it is not mine and I don't manage leave). */
export function useLeaveRequest(id: string | null | undefined) {
  return useQuery({
    queryKey: [...leaveKey, 'request', id],
    enabled: !!id,
    queryFn: async (): Promise<LeaveRequest | null> => {
      const { data, error } = await supabase.from('leave_requests').select('*').eq('id', id!).maybeSingle();
      if (error) throw error;
      return data ? mapRequest(data as Record<string, unknown>) : null;
    },
  });
}

/** Balances for a calendar year: mine, or everyone's (or one person's) for a leave manager. */
export function useLeaveBalances(orgId: string | undefined, year: number, userId?: string | null, enabled = true) {
  return useQuery({
    queryKey: [...leaveKey, 'balances', orgId, year, userId ?? null],
    enabled: !!orgId && enabled,
    queryFn: () => fetchBalances(orgId!, year, userId ?? null),
  });
}

async function fetchBalances(orgId: string, year: number, userId: string | null): Promise<LeaveBalance[]> {
  const { data, error } = await supabase.rpc('leave_balances', { p_org: orgId, p_year: year, p_user: userId });
  if (error) throw error;
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    user_id: r.user_id as string,
    leave_type: r.leave_type as LeaveType,
    allowance: numOrNull(r.allowance),
    carried_in: numOrNull(r.carried_in),
    taken: num(r.taken),
    pending: num(r.pending),
    available: numOrNull(r.available),
  }));
}

/** Balances for several calendar years at once (the Leave report). */
export function useLeaveBalancesForYears(orgId: string | undefined, years: number[], userId?: string | null) {
  return useQueries({
    queries: years.map((year) => ({
      queryKey: [...leaveKey, 'balances', orgId, year, userId ?? null],
      enabled: !!orgId,
      queryFn: () => fetchBalances(orgId!, year, userId ?? null),
    })),
    combine: (results) => ({
      data: results.map((r, i) => ({ year: years[i], rows: r.data ?? [] })),
      isLoading: results.some((r) => r.isLoading),
    }),
  });
}

/** Days a range would count (org working days minus org holidays/closures). */
export function useLeaveDaysPreview(
  orgId: string | undefined,
  from: string,
  to: string,
  halfStart: boolean,
  halfEnd: boolean,
) {
  return useQuery({
    queryKey: [...leaveKey, 'days', orgId, from, to, halfStart, halfEnd],
    enabled: !!orgId && !!from && !!to && from <= to,
    staleTime: 60_000,
    queryFn: async (): Promise<number> => {
      const { data, error } = await supabase.rpc('leave_days', {
        p_org: orgId,
        p_from: from,
        p_to: to,
        p_half_start: halfStart,
        p_half_end: halfEnd,
      });
      if (error) throw error;
      return num(data);
    },
  });
}

/** Allowances of everyone for a year (leave managers; others get only their own). */
export function useLeaveAllowances(orgId: string | undefined, year: number, enabled = true) {
  return useQuery({
    queryKey: [...leaveKey, 'allowances', orgId, year],
    enabled: !!orgId && enabled,
    queryFn: async (): Promise<LeaveAllowance[]> => {
      const { data, error } = await supabase
        .from('leave_allowances')
        .select('*')
        .eq('org_id', orgId!)
        .lte('year', year)
        .order('year', { ascending: false });
      if (error) throw error;
      return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
        ...(r as unknown as LeaveAllowance),
        days: num(r.days),
      }));
    },
  });
}

export interface LeaveConflictTask {
  id: string;
  name: string;
  project_id: string;
  project_name: string;
  start_date: string;
  end_date: string;
}

/**
 * A person's tasks in a period, in the org's projects I can see: what their
 * leave would leave uncovered. Shown to the approver; leave never moves them.
 */
export function useAssigneeTasksInRange(
  orgId: string | undefined,
  userId: string | undefined,
  from: string | undefined,
  to: string | undefined,
) {
  return useQuery({
    queryKey: [...leaveKey, 'conflicts', orgId, userId, from, to],
    enabled: !!orgId && !!userId && !!from && !!to,
    queryFn: async (): Promise<LeaveConflictTask[]> => {
      const { data, error } = await supabase
        .from('work_items')
        .select('id, name, project_id, start_date, end_date, project:projects!inner(name, org_id, deleted_at)')
        .eq('assignee_id', userId!)
        .is('deleted_at', null)
        .eq('project.org_id', orgId!)
        .is('project.deleted_at', null)
        .lte('start_date', to!)
        .gte('end_date', from!)
        .order('start_date', { ascending: true })
        .limit(200);
      if (error) throw error;
      type Row = { id: string; name: string; project_id: string; start_date: string; end_date: string; project: { name: string } | { name: string }[] | null };
      return ((data ?? []) as unknown as Row[]).map((r) => {
        const p = Array.isArray(r.project) ? r.project[0] : r.project;
        return {
          id: r.id,
          name: r.name,
          project_id: r.project_id,
          project_name: p?.name ?? '',
          start_date: r.start_date,
          end_date: r.end_date,
        };
      });
    },
  });
}

// ---- Writing ----------------------------------------------------------------

function useLeaveMutation<I>(fn: (input: I) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      invalidateLeave(qc);
      qc.invalidateQueries({ queryKey: notificationsKey });
    },
  });
}

export interface LeaveInput {
  orgId: string;
  type: LeaveType;
  start: string;
  end: string;
  halfStart: boolean;
  halfEnd: boolean;
  note: string | null;
  /** Record for someone else (leave managers only). */
  userId?: string | null;
}

export function useRequestLeave() {
  return useLeaveMutation(async (i: LeaveInput): Promise<string> => {
    const { data, error } = await supabase.rpc('request_leave', {
      p_org: i.orgId,
      p_type: i.type,
      p_start: i.start,
      p_end: i.end,
      p_half_start: i.halfStart,
      p_half_end: i.halfEnd,
      p_note: i.note,
      p_user: i.userId ?? null,
    });
    if (error) throw error;
    return data as string;
  });
}

export function useDecideLeave() {
  return useLeaveMutation(async (i: { id: string; approve: boolean; note?: string | null }) => {
    const { error } = await supabase.rpc('decide_leave', {
      p_id: i.id,
      p_approve: i.approve,
      p_note: i.note ?? null,
    });
    if (error) throw error;
  });
}

export function useCancelLeave() {
  return useLeaveMutation(async (i: { id: string; note?: string | null }) => {
    const { error } = await supabase.rpc('cancel_leave', { p_id: i.id, p_note: i.note ?? null });
    if (error) throw error;
  });
}

export function useSetLeaveAllowance() {
  return useLeaveMutation(
    async (i: { orgId: string; userId: string; year: number; type: LeaveType; days: number | null }) => {
      const { error } = await supabase.rpc('set_leave_allowance', {
        p_org: i.orgId,
        p_user: i.userId,
        p_year: i.year,
        p_type: i.type,
        p_days: i.days,
      });
      if (error) throw error;
    },
  );
}

// ---- Realtime ---------------------------------------------------------------

/**
 * Refresh leave when a request I can read changes. Realtime applies RLS, so an
 * ordinary member hears only about their own requests; other people's
 * approvals reach them on the next refetch.
 */
export function useLeaveRealtime(orgId: string | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!orgId) return;
    const channel = supabase
      .channel(`leave:${orgId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'leave_requests', filter: `org_id=eq.${orgId}` },
        () => invalidateLeave(qc),
      );
    channel.subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [orgId, qc]);
}
