export type WorkItemLevel = number;
export type DependencyType = 'FS' | 'FF' | 'SS' | 'SF';
export type ProjectRole = 'owner' | 'editor' | 'viewer';
/** guest < member < admin < owner. Guests only see projects shared with them. */
export type OrgRole = 'owner' | 'admin' | 'member' | 'guest';

/** An organization I belong to (my_orgs_list). */
export interface Organization {
  id: string;
  name: string;
  description: string | null;
  is_personal: boolean;
  my_role: OrgRole;
  /** Only for owners/admins of a shared (non-personal) org. */
  invite_code: string | null;
  /** Owners, admins and members. */
  member_count: number;
  guest_count: number;
  /** Projects in the org that I can see. */
  project_count: number;
  created_at: string;
}

/** A person in an org (org_members_list). */
export interface OrgMember {
  user_id: string;
  role: OrgRole;
  joined_at: string;
  email?: string;
  display_name?: string;
  first_name?: string | null;
  last_name?: string | null;
  /** Their own project roles in this org — for a guest, exactly what they can see. */
  projects: { id: string; name: string; role: ProjectRole }[];
}

/** Effective access of one person to one project in an org (org_project_members). */
export interface OrgProjectMember {
  project_id: string;
  user_id: string;
  role: ProjectRole;
  direct_role: ProjectRole | null;
  org_role: OrgRole | null;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
}

export interface Project {
  id: string;
  org_id: string;
  name: string;
  description: string | null;
  working_days: number[];
  /** Org public holidays block this project's schedule (org closures always do). */
  follow_org_holidays?: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by?: string | null;
  client_id: string | null;
  /** Set when the project is marked completed; null while active. */
  completed_at?: string | null;
  completed_by?: string | null;
}

/** My own pin / hide state for one project (project_user_prefs). */
export interface ProjectUserPref {
  project_id: string;
  pinned_at: string | null;
  hidden_at: string | null;
}

export interface Client {
  id: string;
  org_id: string;
  name: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type FeedbackType = 'feature' | 'bug';
export type FeedbackStatus = 'new' | 'approved' | 'in_progress' | 'done' | 'rejected';
export type FeedbackPriority = 'low' | 'medium' | 'high' | 'critical';

/** A feature request or bug report sent to the app admins (feature_requests). */
export interface FeatureRequest {
  id: string;
  type: FeedbackType;
  title: string;
  description: string;
  /** Bugs only. */
  steps_to_reproduce: string | null;
  /** Bugs only. */
  priority: FeedbackPriority | null;
  status: FeedbackStatus;
  /** Null once the sender's account is deleted. */
  submitted_by: string | null;
  /** Copied when sent. */
  sender_name: string | null;
  sender_email: string | null;
  /** The shared org picked in the sender's top bar when sent; null from Personal. */
  org_id: string | null;
  org_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectClientInfo {
  project_id: string;
  client_id: string;
  client_name: string;
}

export interface ProjectMember {
  project_id: string;
  user_id: string;
  role: ProjectRole;
  joined_at: string;
  email?: string;
  display_name?: string;
  first_name?: string | null;
  last_name?: string | null;
  // From project_members_list: `role` is the effective role. direct_role is the
  // person's own project_members row (null when access comes only from the org);
  // org_role is their role in the project's organization.
  direct_role?: ProjectRole | null;
  org_role?: OrgRole | null;
}

// A deleted project the caller owns (deleted_projects_list).
export interface DeletedProject {
  id: string;
  org_id: string;
  name: string;
  description: string | null;
  deleted_at: string;
  deleted_by: string | null;
  deleted_by_name: string | null;
}

export interface ProjectInvite {
  id: string;
  project_id: string;
  email: string;
  role: ProjectRole;
  invited_by: string;
  token: string;
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
}

export interface WorkItem {
  id: string;
  project_id: string;
  parent_id: string | null;
  level: WorkItemLevel;
  name: string;
  description: string | null;
  deliverable: string | null;
  start_date: string | null;
  end_date: string | null;
  duration_days: number | null;
  // Committed range of a parent (both or neither). Its start_date/end_date are
  // the envelope of this range and its children; null = fit to sub-tasks.
  planned_start: string | null;
  planned_end: string | null;
  progress: number;
  assignee_id: string | null;
  position: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type CalendarEventKind = 'holiday' | 'closure' | 'event' | 'unavailable';

/**
 * A calendar row (calendar_events): org-wide when project_id is null.
 * holiday (org only) and closure block scheduling; event is information only;
 * unavailable names a person in one project (a warning, never a reschedule).
 */
export interface CalendarEvent {
  id: string;
  org_id: string;
  project_id: string | null;
  user_id: string | null;
  kind: CalendarEventKind;
  title: string;
  notes: string | null;
  start_date: string;
  end_date: string;
  /** Made (or adopted) by the org's SA public holidays switch; removed when it goes off. */
  auto_holiday?: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * A range that blocks scheduling in one project (project_blocking_ranges):
 * its own closures, org closures, and org holidays if the project follows them.
 * The server's non_working_dates() reads the same function.
 */
export interface BlockingRange {
  project_id: string;
  event_id: string;
  kind: 'holiday' | 'closure';
  title: string;
  start_date: string;
  end_date: string;
  org_wide: boolean;
}

export type LeaveType = 'annual' | 'sick' | 'family' | 'unpaid' | 'other';
export const LEAVE_TYPES: LeaveType[] = ['annual', 'sick', 'family', 'unpaid', 'other'];
export type LeaveStatus = 'pending' | 'approved' | 'declined' | 'cancelled';

/**
 * A leave request (leave_requests). Readable by the person and by leave
 * managers (the org's leave approver and its owners/admins); written only
 * through request_leave / decide_leave / cancel_leave.
 */
export interface LeaveRequest {
  id: string;
  org_id: string;
  user_id: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  half_start: boolean;
  half_end: boolean;
  days: number;
  note: string | null;
  status: LeaveStatus;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Who is out (org_whos_out): approved leave of every member; pending leave
 * only of myself, or of everyone for a leave manager. Type and note are null
 * unless it is my own leave or I manage leave.
 */
export interface WhosOut {
  id: string;
  user_id: string;
  start_date: string;
  end_date: string;
  half_start: boolean;
  half_end: boolean;
  days: number;
  status: 'pending' | 'approved';
  leave_type: LeaveType | null;
  note: string | null;
}

/** One person's balance of one leave type in one calendar year (leave_balances). */
export interface LeaveBalance {
  user_id: string;
  leave_type: LeaveType;
  /** null = not tracked for this person. */
  allowance: number | null;
  /** Annual leave only: unused days from earlier years (may be negative). */
  carried_in: number | null;
  taken: number;
  pending: number;
  /** allowance + carried − taken − pending; null when not tracked. */
  available: number | null;
}

export interface LeaveAllowance {
  org_id: string;
  user_id: string;
  year: number;
  leave_type: LeaveType;
  days: number;
  updated_by: string | null;
  updated_at: string;
}

/** org_leave_settings: readable by every member. */
export interface OrgLeaveSettings {
  leave_approver_id: string | null;
  /** ISO weekdays (1 = Monday) that count as leave days. */
  working_days: number[];
  /** 1–12: the month the financial year starts (CreoX: 3, March). */
  financial_year_start_month: number;
}

export interface Dependency {
  id: string;
  project_id: string;
  predecessor_id: string;
  successor_id: string;
  type: DependencyType;
  lag_days: number;
  created_at: string;
}

export interface Comment {
  id: string;
  work_item_id: string;
  project_id: string;
  author_id: string;
  parent_comment_id: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}

export interface WorkItemAttachment {
  id: string;
  work_item_id: string;
  project_id: string;
  storage_path: string;
  file_name: string;
  file_size: number;
  mime_type: string | null;
  uploaded_by: string | null;
  created_at: string;
}

export type NotificationEvent =
  | 'assigned'
  | 'mentioned_in_comment'
  | 'comment_on_assigned_item'
  | 'invited'
  | 'predecessor_moved'
  | 'assigned_item_deleted'
  | 'feedback_received'
  | 'feedback_status'
  | 'leave_requested'
  | 'leave_decided'
  | 'leave_cancelled';

export interface NotificationPayload {
  name?: string;
  level?: number;
  comment_id?: string;
  predecessor_id?: string;
  predecessor_name?: string;
  /** feedback_received / feedback_status */
  type?: FeedbackType;
  priority?: FeedbackPriority;
  /** Feedback status, or a leave request's status for leave_*. */
  status?: FeedbackStatus | LeaveStatus;
  /** feedback_received: who sent it (name or email). */
  sender?: string;
  /** leave_*: the request, and names copied when it was sent. */
  org_id?: string;
  leave_type?: LeaveType;
  days?: number;
  start_date?: string;
  end_date?: string;
  person_id?: string;
  person_name?: string | null;
  actor_name?: string | null;
}

export interface AppNotification {
  id: string;
  user_id: string;
  project_id: string | null;
  actor_id: string | null;
  event_type: NotificationEvent;
  entity_id: string | null;
  payload: NotificationPayload;
  read_at: string | null;
  created_at: string;
  project?: { name: string } | null;
  actor?: { first_name: string | null; last_name: string | null } | null;
}

export interface AuditLogEntry {
  id: number;
  project_id: string;
  actor_id: string;
  entity_type: 'work_item' | 'dependency' | 'project_member' | 'project_team';
  entity_id: string;
  action: 'create' | 'update' | 'delete' | 'restore';
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  at: string;
}

export interface UserSettings {
  user_id: string;
  first_name: string | null;
  last_name: string | null;
  notifications_enabled: boolean;
  /** The organization picked in the top bar. */
  current_org_id: string | null;
  updated_at: string;
}

export interface TimeEntry {
  id: string;
  user_id: string;
  project_id: string;
  work_item_id: string | null;
  custom_task_text: string | null;
  notes: string | null;
  start_at: string;
  end_at: string | null;
  created_at: string;
  updated_at: string;
}

/** A saved Reports page layout, shared within the organization. */
export interface ReportTemplate {
  id: string;
  org_id: string;
  name: string;
  /** A ReportLayout; validate with normalizeLayout before use. */
  layout: unknown;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export type TrackerTaskMode = 'none' | 'workItem' | 'custom';

export interface TrackerTarget {
  project_id: string;
  work_item_id: string | null;
  custom_task_text: string | null;
}

export interface TrackerTargetLabel extends TrackerTarget {
  client_name: string | null;
  project_name: string;
  work_item_path: string[] | null;
}
