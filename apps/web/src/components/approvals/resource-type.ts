import { useTranslations } from 'next-intl';

/** Reads a request's resource type as words ("Leave request"); an unknown type falls back to its key. */
export function useResourceTypeLabel(): (resourceType: string) => string {
  const t = useTranslations('approvals.resourceType');
  return (rt) => (t.has(rt) ? t(rt as 'task') : rt);
}
