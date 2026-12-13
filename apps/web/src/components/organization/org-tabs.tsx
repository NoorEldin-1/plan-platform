'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { TransitionLink } from '../../lib/view-transitions';

const TABS = ['members', 'departments', 'teams', 'roles', 'schedules'] as const;

/** Section tabs of the organization area (reference `.subnav`). */
export function OrgTabs() {
  const t = useTranslations('org');
  const pathname = usePathname();
  return (
    <nav className="subnav" aria-label={t('sectionNav')}>
      {TABS.map((tab) => {
        const href = `/organization/${tab}`;
        const current = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <TransitionLink
            key={tab}
            className="chip"
            href={href}
            aria-current={current ? 'page' : undefined}
          >
            {t(`tabs.${tab}`)}
          </TransitionLink>
        );
      })}
    </nav>
  );
}
