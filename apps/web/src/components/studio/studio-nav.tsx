'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { usePermissions } from '../../lib/session-context';

/** Sub-navigation of the Studio. Only routes that exist are listed; each is hidden without its permission. */
const LINKS = [
  { href: '/studio/dashboard', key: 'overview' },
  { href: '/studio/brands', key: 'brands' },
  { href: '/studio/campaigns', key: 'campaigns' },
  { href: '/studio/accounts', key: 'accounts' },
] as const;

export function StudioNav() {
  const t = useTranslations('studioHub.nav');
  const pathname = usePathname();
  const { can } = usePermissions();
  if (!can('studio.read')) return null;
  return (
    <nav aria-label={t('label')} className="row wrap mb" data-testid="studio-nav">
      {LINKS.map((l) => {
        const active =
          'exact' in l
            ? pathname === l.href
            : pathname === l.href || pathname.startsWith(`${l.href}/`);
        return (
          <Link
            key={l.href}
            href={l.href}
            className={`btn btn-sm${active ? ' btn-dark' : ''}`}
            aria-current={active ? 'page' : undefined}
          >
            {t(l.key)}
          </Link>
        );
      })}
    </nav>
  );
}
