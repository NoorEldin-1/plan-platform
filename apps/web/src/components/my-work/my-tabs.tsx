'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { TransitionLink } from '../../lib/view-transitions';

export type MyTab =
  | 'tasks'
  | 'calendar'
  | 'projects'
  | 'approvals'
  | 'time'
  | 'timesheets'
  | 'goals'
  | 'documents'
  | 'leave'
  | 'report'
  | 'team-reports';

/** Section tabs of "My workspace" (reference `.subnav`). */
export function MyTabs({ tabs }: { tabs: MyTab[] }) {
  const t = useTranslations('myWork.tabs');
  const pathname = usePathname();
  return (
    <nav className="subnav" aria-label={t('label')}>
      {tabs.map((tab) => {
        const href = `/me/${tab}`;
        const current = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <TransitionLink
            key={tab}
            className="chip"
            href={href}
            aria-current={current ? 'page' : undefined}
            data-testid={`mytab-${tab}`}
          >
            {t(tab === 'team-reports' ? 'teamReports' : tab)}
          </TransitionLink>
        );
      })}
    </nav>
  );
}
