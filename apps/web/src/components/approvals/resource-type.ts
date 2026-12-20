import { useLocale, useTranslations } from 'next-intl';
import type { ApprovalSubject } from '../../lib/api/approvals';
import { shortId } from './labels';

/** Reads a request's resource type as words ("Leave request"); an unknown type falls back to its key. */
export function useResourceTypeLabel(): (resourceType: string) => string {
  const t = useTranslations('approvals.resourceType');
  return (rt) => (t.has(rt) ? t(rt as 'task') : rt);
}

/** A subject in the UI language: `title` (a project), `detail` (a gate) and `link`. */
export function localizeSubject(
  subject: ApprovalSubject,
  locale: string,
): { title: string; detail: string; link: string } {
  const ar = locale === 'ar';
  return {
    title: ar ? subject.titleAr : subject.title,
    detail: ar ? subject.detailAr : subject.detail,
    link: subject.link,
  };
}

/**
 * The name of a request on the approval screens: "Project · G1 Management approval" when its module names it,
 * otherwise the resource type in words and a short id.
 */
export function useRequestLabel(): (r: {
  resourceType: string;
  resourceId: string;
  subject?: ApprovalSubject | null;
}) => string {
  const typeLabel = useResourceTypeLabel();
  const locale = useLocale();
  return (r) => {
    if (r.subject) {
      const s = localizeSubject(r.subject, locale);
      return `${s.title} · ${s.detail}`;
    }
    return `${typeLabel(r.resourceType)} · ${shortId(r.resourceId)}`;
  };
}
