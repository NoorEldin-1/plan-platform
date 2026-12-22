import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Providers } from '../components/providers';
import { NavProgress } from '../components/shell/nav-progress';
import { dirOf, type Locale } from '../i18n/config';
import { getOptionalSession } from '../lib/session';
import { getServerPrefs } from '../lib/server-prefs';
import './globals.css';

// Design reference fonts, self-hosted (vendored woff2 in ./fonts, all SIL OFL 1.1) so builds never need the network.
// Only the regular weight of each family is preloaded; the heavier weights are fetched when a page first uses them.
// Inter and JetBrains Mono are variable files (every weight in one file) wired through --font-inter /
// --font-jetbrains-mono; IBM Plex Sans Arabic is static, so its two instances share one family name
// ('IBM Plex Sans Arabic', which tokens.css lists after Inter so Arabic glyphs fall through to it).
const inter = localFont({
  src: [{ path: './fonts/inter-latin-wght-normal.woff2', weight: '100 900', style: 'normal' }],
  variable: '--font-inter',
  display: 'swap',
});
const plexArabicRegular = localFont({
  src: [
    {
      path: './fonts/ibm-plex-sans-arabic-arabic-400-normal.woff2',
      weight: '400',
      style: 'normal',
    },
  ],
  declarations: [{ prop: 'font-family', value: "'IBM Plex Sans Arabic'" }],
  variable: '--font-plex-arabic-regular',
  display: 'swap',
  preload: true,
});
const plexArabicHeavy = localFont({
  src: [
    {
      path: './fonts/ibm-plex-sans-arabic-arabic-500-normal.woff2',
      weight: '500',
      style: 'normal',
    },
    {
      path: './fonts/ibm-plex-sans-arabic-arabic-600-normal.woff2',
      weight: '600',
      style: 'normal',
    },
    {
      path: './fonts/ibm-plex-sans-arabic-arabic-700-normal.woff2',
      weight: '700',
      style: 'normal',
    },
  ],
  declarations: [{ prop: 'font-family', value: "'IBM Plex Sans Arabic'" }],
  variable: '--font-plex-arabic-heavy',
  display: 'swap',
  preload: false,
});
// Monospace is only used for ids and code: fetched on first use, never preloaded.
const jetbrainsMono = localFont({
  src: [
    { path: './fonts/jetbrains-mono-latin-wght-normal.woff2', weight: '100 800', style: 'normal' },
  ],
  variable: '--font-jetbrains-mono',
  display: 'swap',
  preload: false,
});
const fontClasses = [
  inter.variable,
  plexArabicRegular.variable,
  plexArabicHeavy.variable,
  jetbrainsMono.variable,
].join(' ');

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common');
  return { title: { default: 'Plane', template: '%s · Plane' }, description: t('tagline') };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = (await getLocale()) as Locale;
  const [messages, prefs, session, t] = await Promise.all([
    getMessages(),
    getServerPrefs(),
    getOptionalSession(),
    getTranslations('common'),
  ]);
  return (
    <html lang={locale} dir={dirOf(locale)} data-theme={prefs.theme} className={fontClasses}>
      <body>
        <a className="skip-link" href="#main">
          {t('skipToContent')}
        </a>
        <NavProgress />
        <NextIntlClientProvider locale={locale} messages={messages}>
          <Providers session={session} theme={prefs.theme} sidebar={prefs.sidebar}>
            {children}
          </Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
