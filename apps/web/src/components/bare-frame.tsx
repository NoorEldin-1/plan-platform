'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Button, Icon } from '@plan/ui';
import { usePrefs } from '../lib/prefs-context';

/** Theme + language buttons used on pages without the app shell (login, org picker, errors). */
export function PrefButtons() {
  const t = useTranslations('shell');
  const { theme, toggleTheme, toggleLocale, locale } = usePrefs();
  return (
    <>
      <Button
        variant="ghost"
        iconOnly
        aria-label={locale === 'ar' ? 'English' : 'العربية'}
        title={locale === 'ar' ? 'English' : 'العربية'}
        onClick={toggleLocale}
        data-act="lang"
      >
        <Icon name="globe" />
      </Button>
      <Button
        variant="ghost"
        iconOnly
        aria-label={t('toggleTheme')}
        title={t('toggleTheme')}
        data-act="theme"
        onClick={(e) => toggleTheme(e.currentTarget)}
      >
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </Button>
    </>
  );
}

/** Full-page frame for pages that render outside the app shell. */
export function BareFrame({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="hm-pg hm-solo">
      <div className="hm-solo-bar">
        <div className="brandmark">
          <span className="logo">
            <Icon name="layers" size={17} />
          </span>
          <span>Plane</span>
        </div>
        <div className="row">
          <PrefButtons />
          {actions}
        </div>
      </div>
      <main className="hm-solo-main" id="main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
