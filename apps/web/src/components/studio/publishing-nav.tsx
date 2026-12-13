'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { TransitionLink } from '../../lib/view-transitions';

const TABS = ['calendar', 'queue', 'analytics', 'inbox'] as const;

/** Links between the publishing screens of the Studio (reference `.subnav`). */
export function PublishingNav() {
  const t = useTranslations('studioPublishing.nav');
  const pathname = usePathname();
  return (
    <nav className="subnav" aria-label={t('label')}>
      {TABS.map((tab) => {
        const href = `/studio/${tab}`;
        return (
          <TransitionLink
            key={tab}
            className="chip"
            href={href}
            aria-current={pathname === href ? 'page' : undefined}
          >
            {t(tab)}
          </TransitionLink>
        );
      })}
    </nav>
  );
}
