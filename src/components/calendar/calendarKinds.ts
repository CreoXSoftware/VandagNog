import type { CalendarEventKind } from '@/types/db';

// One colour per kind, shared by the org Calendar page and the project tab.
// Holidays and closures block scheduling; events and unavailability do not.

export const KIND_CHIP: Record<CalendarEventKind, string> = {
  holiday: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  closure: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  event: 'bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-200',
  unavailable: 'bg-violet-100 text-violet-900 dark:bg-violet-900/40 dark:text-violet-200',
};

/** A whole day cell tinted by the strongest kind on it. */
export const KIND_CELL: Record<CalendarEventKind, string> = {
  holiday: 'bg-red-50 dark:bg-red-950/40',
  closure: 'bg-amber-50 dark:bg-amber-950/40',
  event: '',
  unavailable: '',
};

export const KIND_DOT: Record<CalendarEventKind, string> = {
  holiday: 'bg-red-500',
  closure: 'bg-amber-500',
  event: 'bg-sky-500',
  unavailable: 'bg-violet-500',
};

/** Strongest first: what a day cell shows when several overlap. */
export const KIND_ORDER: CalendarEventKind[] = ['holiday', 'closure', 'event', 'unavailable'];

export function isBlocking(kind: CalendarEventKind): boolean {
  return kind === 'holiday' || kind === 'closure';
}
