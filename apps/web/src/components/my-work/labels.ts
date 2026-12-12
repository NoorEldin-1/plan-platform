import type { BadgeTone } from '@plan/ui';

export const STATUS_TONE: Record<string, BadgeTone> = {
  backlog: 'gray',
  todo: 'gray',
  in_progress: 'blue',
  submitted: 'violet',
  in_review: 'violet',
  pending_approval: 'amber',
  changes_requested: 'amber',
  completed: 'green',
  blocked: 'red',
  cancelled: 'gray',
};
export const PRIORITY_TONE: Record<string, BadgeTone> = {
  urgent: 'red',
  high: 'amber',
  normal: 'blue',
  low: 'gray',
};

/** Project title in the reader's language (Arabic title when the UI is Arabic and one exists). */
export const projectTitle = (
  p: { title: string; titleAr: string | null },
  locale: string,
): string => (locale === 'ar' && p.titleAr ? p.titleAr : p.title);
