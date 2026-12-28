'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { usePermissions } from '../../lib/session-context';
import { TransitionLink } from '../../lib/view-transitions';

const TABS = [
  { href: '/studio/plan', key: 'plan', permission: 'social.read' },
  { href: '/studio/plan/ideas', key: 'ideas', permission: 'social.read' },
  { href: '/studio?tab=files', key: 'files', permission: 'file.read' },
] as const;

/** The Studio's own tabs. One the person cannot open is not shown; a single tab is no choice, so none is. */
export function PlanTabs() {
  const t = useTranslations('contentPlan.tabs');
  const pathname = usePathname();
  const { can } = usePermissions();
  const tabs = TABS.filter((x) => can(x.permission));
  if (tabs.length < 2) return null;
  return (
    <nav className="tabs cp-tabs" aria-label={t('label')} data-testid="plan-tabs">
      {tabs.map((x) => (
        <TransitionLink
          key={x.key}
          href={x.href}
          className="tab"
          aria-current={pathname === x.href.split('?')[0] ? 'page' : undefined}
        >
          {t(x.key)}
        </TransitionLink>
      ))}
    </nav>
  );
}
