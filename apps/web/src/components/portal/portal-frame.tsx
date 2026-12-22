'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Button, Icon } from '@plan/ui';
import { PrefButtons } from '../bare-frame';
import { useSignOut } from '../sign-out';

/** Frame of the client portal: brand, two links, language/theme and sign-out. No staff navigation at all. */
export function PortalFrame({ children, csrfToken }: { children: ReactNode; csrfToken?: string }) {
  const t = useTranslations('portal.nav');
  const pathname = usePathname();
  const signOut = useSignOut(csrfToken);
  const links = [
    {
      href: '/portal',
      label: t('projects'),
      active: pathname === '/portal' || pathname.startsWith('/portal/projects'),
    },
    {
      href: '/portal/approvals',
      label: t('approvals'),
      active: pathname.startsWith('/portal/approvals'),
    },
  ];
  return (
    <div className="hm-pg hm-solo" data-testid="portal-frame">
      <header className="hm-solo-bar pt-bar">
        <div className="brandmark">
          <span className="logo">
            <Icon name="layers" size={17} />
          </span>
          <span>Plane</span>
        </div>
        <nav className="pt-nav" aria-label={t('label')}>
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              {...(l.active ? { 'aria-current': 'page' as const } : {})}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="row">
          <PrefButtons />
          {signOut.form}
          <Button
            size="sm"
            icon="logout"
            onClick={() => (signOut.submit ? signOut.submit() : window.location.assign('/login'))}
          >
            {t('signOut')}
          </Button>
        </div>
      </header>
      <main className="pt-main" id="main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
