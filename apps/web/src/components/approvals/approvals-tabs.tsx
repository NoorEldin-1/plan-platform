'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { TransitionLink } from '../../lib/view-transitions';

export type ApprovalsTab = 'inbox' | 'mine' | 'templates' | 'delegations';

/** Section tabs of the approvals area (reference `.subnav`). */
export function ApprovalsTabs({ tabs }: { tabs: ApprovalsTab[] }) {
  const t = useTranslations('approvals');
  const pathname = usePathname();
  return (
    <nav className="subnav" aria-label={t('sectionNav')}>
      {tabs.map((tab) => {
        const href = `/approvals/${tab}`;
        const current = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <TransitionLink
            key={tab}
            className="chip"
            href={href}
            aria-current={current ? 'page' : undefined}
            data-testid={`tab-${tab}`}
          >
            {t(`tabs.${tab}`)}
          </TransitionLink>
        );
      })}
    </nav>
  );
}
