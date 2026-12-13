'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { TransitionLink } from '../../lib/view-transitions';

import { hasPermission } from '../../lib/permissions';

const TABS = [
  { id: 'settings', permission: ['settings.manage', 'ai.manage_policy'] },
  { id: 'integrations', permission: 'integration.manage' },
] as const;

/** Section tabs of the admin area (reference `.subnav`). */
export function AdminTabs({ granted }: { granted: readonly string[] }) {
  const t = useTranslations('adminSettings');
  const pathname = usePathname();
  const visible = TABS.filter((tab) => hasPermission(granted, tab.permission));
  if (visible.length === 0) return null;
  return (
    <nav className="subnav" aria-label={t('sectionNav')}>
      {visible.map(({ id: tab }) => {
        const href = `/admin/${tab}`;
        return (
          <TransitionLink
            key={tab}
            className="chip"
            href={href}
            aria-current={pathname === href ? 'page' : undefined}
          >
            {t(`tabs.${tab}`)}
          </TransitionLink>
        );
      })}
    </nav>
  );
}
