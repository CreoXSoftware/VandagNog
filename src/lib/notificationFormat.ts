import type { AppNotification, FeedbackStatus, NotificationEvent } from '@/types/db';
import type { TKey } from '@/lib/i18n';
import { displayName } from '@/lib/userDisplay';
import { feedbackPriorityKey, feedbackStatusKey } from '@/lib/feedbackDisplay';

export interface NotificationView {
  headline: string;
  meta: string[];
  navigate: { projectId: string; itemId: string; tab?: 'comments' | 'details' } | null;
  /** feedback_*: the request to open on the Feedback page. */
  feedbackId: string | null;
  /** leave_*: the request to open on the Calendar, and its organization. */
  leave: { id: string; orgId: string | null } | null;
}

function fmtDay(s: string | undefined, locale: string): string {
  if (!s) return '';
  const d = new Date(s + 'T00:00:00');
  return isNaN(d.getTime()) ? s : d.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
}

function leaveRange(n: AppNotification, locale: string): string {
  const a = fmtDay(n.payload?.start_date, locale);
  const b = fmtDay(n.payload?.end_date, locale);
  return a === b ? a : `${a} – ${b}`;
}

type T = (key: TKey, vars?: Record<string, string | number>) => string;

const commentEvents = new Set<NotificationEvent>(['mentioned_in_comment', 'comment_on_assigned_item']);

export function formatNotification(n: AppNotification, t: T, locale = 'en-ZA'): NotificationView {
  const actorName = n.actor ? displayName(n.actor) : null;
  const itemName = n.payload?.name || t('notifications.unknownItem');
  const projectName = n.project?.name ?? null;
  const level = typeof n.payload?.level === 'number' ? `L${n.payload.level + 1}` : null;

  const vars: Record<string, string> = {
    actor: actorName ?? t('notifications.someone'),
    name: itemName,
  };

  let headline: string;
  switch (n.event_type) {
    case 'assigned':
      headline = t(actorName ? 'notifications.events.assigned' : 'notifications.events.assigned_system', vars);
      break;
    case 'assigned_item_deleted':
      headline = t(
        actorName ? 'notifications.events.assigned_item_deleted' : 'notifications.events.assigned_item_deleted_system',
        vars,
      );
      break;
    case 'mentioned_in_comment':
      headline = t(
        actorName ? 'notifications.events.mentioned_in_comment' : 'notifications.events.mentioned_in_comment_system',
        vars,
      );
      break;
    case 'comment_on_assigned_item':
      headline = t(
        actorName
          ? 'notifications.events.comment_on_assigned_item'
          : 'notifications.events.comment_on_assigned_item_system',
        vars,
      );
      break;
    case 'predecessor_moved': {
      const predName = n.payload?.predecessor_name;
      if (predName) {
        headline = t(
          actorName ? 'notifications.events.predecessor_moved' : 'notifications.events.predecessor_moved_system',
          { ...vars, predName },
        );
      } else {
        headline = t('notifications.events.predecessor_moved_no_pred', vars);
      }
      break;
    }
    case 'invited':
      headline = t('notifications.events.invited');
      break;
    case 'feedback_received':
      // The sender's name travels in the payload: app admins usually can't
      // read the sender's profile.
      headline = t(
        n.payload?.type === 'bug'
          ? 'notifications.events.feedback_received_bug'
          : 'notifications.events.feedback_received_feature',
        { ...vars, actor: n.payload?.sender ?? vars.actor },
      );
      break;
    case 'feedback_status':
      headline = t('notifications.events.feedback_status', {
        ...vars,
        status: n.payload?.status ? t(feedbackStatusKey[n.payload.status as FeedbackStatus]) : '',
      });
      break;
    case 'leave_requested':
    case 'leave_decided':
    case 'leave_cancelled': {
      const lv = {
        ...vars,
        actor: n.payload?.actor_name || vars.actor,
        person: n.payload?.person_name || t('notifications.someone'),
        type: n.payload?.leave_type ? t(`leave.types.${n.payload.leave_type}` as TKey).toLowerCase() : '',
        range: leaveRange(n, locale),
        days: String(n.payload?.days ?? ''),
      };
      const forMe = n.payload?.person_id === n.user_id;
      if (n.event_type === 'leave_requested') {
        headline = t(
          n.payload?.status === 'approved' ? 'notifications.events.leave_recorded' : 'notifications.events.leave_requested',
          lv,
        );
      } else if (n.event_type === 'leave_decided') {
        headline = t(
          n.payload?.status === 'declined' ? 'notifications.events.leave_declined' : 'notifications.events.leave_approved',
          lv,
        );
      } else {
        headline = t(forMe ? 'notifications.events.leave_cancelled_yours' : 'notifications.events.leave_cancelled', lv);
      }
      break;
    }
    default:
      headline = String(n.event_type);
  }

  const meta: string[] = [];
  if (projectName) meta.push(projectName);
  if (level) meta.push(level);
  if (n.event_type === 'feedback_received' && n.payload?.priority) {
    meta.push(`${t('feedback.priority')}: ${t(feedbackPriorityKey[n.payload.priority])}`);
  }

  const navigate =
    n.project_id && n.entity_id && n.event_type !== 'assigned_item_deleted'
      ? {
          projectId: n.project_id,
          itemId: n.entity_id,
          tab: commentEvents.has(n.event_type) ? ('comments' as const) : undefined,
        }
      : null;

  const feedbackId =
    (n.event_type === 'feedback_received' || n.event_type === 'feedback_status') && n.entity_id
      ? n.entity_id
      : null;

  const leave =
    n.event_type.startsWith('leave_') && n.entity_id
      ? { id: n.entity_id, orgId: n.payload?.org_id ?? null }
      : null;
  if (leave && n.payload?.days != null) {
    meta.push(t('leave.nDays', { n: String(n.payload.days).replace(/\.0$/, '') }));
  }

  return { headline, meta, navigate, feedbackId, leave };
}
