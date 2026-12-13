'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { TransitionLink } from '../../lib/view-transitions';

const TABS = ['settings', 'integrations'] as const;

/** Section tabs of the admin area (reference `.subnav`). */
export function AdminTabs() {
  const t = useTranslations('adminSettings');
  const pathname = usePathname();
  return (
    <nav className="subnav" aria-label={t('sectionNav')}>
      {TABS.map((tab) => {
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
