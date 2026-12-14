'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, type ReactNode } from 'react';
import { cx } from '@plan/ui';
import { useLocale } from 'next-intl';
import { usePrefs } from '../../lib/prefs-context';
import { stagger } from '../../lib/stagger';
import { Sidebar } from './sidebar';
import { Topbar } from './topbar';

/** Reference shell: sticky topbar + expandable/collapsible sidebar + the only scrolling region (`.main`). */
export function AppShell({ children }: { children: ReactNode }) {
  const { sidebar, toggleSidebar } = usePrefs();
  const pathname = usePathname();
  const locale = useLocale();
  const mainRef = useRef<HTMLElement>(null);

  // `[` toggles the sidebar (ignored while typing), Ctrl/Cmd+K focuses search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target?.closest('input,textarea,select,[contenteditable="true"]');
      if (e.key === '[' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        toggleSidebar();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        document.getElementById('global-search')?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toggleSidebar]);

  useEffect(() => {
    mainRef.current?.scrollTo(0, 0);
    stagger(mainRef.current);
  }, [pathname, locale]);

  return (
    <div className="app">
      <div className={cx('frame', sidebar === 'expanded' && 'is-expanded')}>
        <Topbar />
        <Sidebar />
        <main className="main" id="main" tabIndex={-1} ref={mainRef}>
          {children}
        </main>
      </div>
    </div>
  );
}
