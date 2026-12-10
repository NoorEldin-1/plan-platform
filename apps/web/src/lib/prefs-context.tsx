'use client';

import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { Locale } from '../i18n/config';
import { COOKIES, writeCookie, type SidebarState, type Theme } from './prefs';
import { useViewTransition } from './view-transitions';

interface PrefsApi {
  theme: Theme;
  sidebar: SidebarState;
  locale: Locale;
  toggleTheme: (origin?: HTMLElement | null) => void;
  toggleSidebar: () => void;
  toggleLocale: () => void;
}

const Ctx = createContext<PrefsApi | null>(null);

export function PrefsProvider({
  initialTheme,
  initialSidebar,
  children,
}: {
  initialTheme: Theme;
  initialSidebar: SidebarState;
  children: ReactNode;
}) {
  const router = useRouter();
  const { run } = useViewTransition();
  const locale = useLocale() as Locale;
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [sidebar, setSidebar] = useState<SidebarState>(initialSidebar);

  // `data-theme` is what the CSS tokens key off; keep it in sync with state (also inside flushSync).
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const toggleTheme = useCallback(
    (origin?: HTMLElement | null) => {
      const next: Theme = theme === 'dark' ? 'light' : 'dark';
      writeCookie(COOKIES.theme, next);
      run('theme', () => setTheme(next), { sync: true, origin });
    },
    [theme, run],
  );

  const toggleSidebar = useCallback(() => {
    const next: SidebarState = sidebar === 'expanded' ? 'collapsed' : 'expanded';
    writeCookie(COOKIES.sidebar, next);
    run('layout', () => setSidebar(next), { sync: true });
  }, [sidebar, run]);

  const toggleLocale = useCallback(() => {
    writeCookie(COOKIES.locale, locale === 'ar' ? 'en' : 'ar');
    run('fade', () => router.refresh());
  }, [locale, router, run]);

  const value = useMemo(
    () => ({ theme, sidebar, locale, toggleTheme, toggleSidebar, toggleLocale }),
    [theme, sidebar, locale, toggleTheme, toggleSidebar, toggleLocale],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePrefs(): PrefsApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePrefs must be used inside <PrefsProvider>');
  return v;
}
