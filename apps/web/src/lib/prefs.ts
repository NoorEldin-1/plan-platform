import type { Locale } from '../i18n/config';

export type Theme = 'light' | 'dark';
export type SidebarState = 'expanded' | 'collapsed';

export const COOKIES = {
  locale: 'plan-locale',
  theme: 'plan-theme',
  sidebar: 'plan-sidebar',
  org: 'plan-org',
  role: 'plan-role',
} as const;

export const isTheme = (v: unknown): v is Theme => v === 'light' || v === 'dark';
export const isSidebarState = (v: unknown): v is SidebarState =>
  v === 'expanded' || v === 'collapsed';

const ONE_YEAR = 60 * 60 * 24 * 365;

/** Client-side cookie write (preferences are not secrets; SameSite=Lax, 1 year). */
export function writeCookie(name: string, value: string): void {
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${ONE_YEAR}; SameSite=Lax`;
}

export type { Locale };
