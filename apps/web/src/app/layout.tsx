import type { Metadata } from 'next';
import { IBM_Plex_Sans_Arabic, Inter, JetBrains_Mono } from 'next/font/google';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Providers } from '../components/providers';
import { dirOf, type Locale } from '../i18n/config';
import { getOptionalSession } from '../lib/session';
import { getServerPrefs } from '../lib/server-prefs';
import './globals.css';

// Design reference fonts, self-hosted by next/font and wired to the --font / --mono tokens
// (tokens.css reads --font-inter, --font-plex-arabic and --font-jetbrains-mono).
const inter = Inter({
  subsets: ['latin', 'latin-ext'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});
const plexArabic = IBM_Plex_Sans_Arabic({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-plex-arabic',
  display: 'swap',
});
const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});
const fontClasses = `${inter.variable} ${plexArabic.variable} ${jetbrainsMono.variable}`;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common');
  return { title: { default: 'PLAN', template: '%s · PLAN' }, description: t('tagline') };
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
        <NextIntlClientProvider locale={locale} messages={messages}>
          <Providers session={session} theme={prefs.theme} sidebar={prefs.sidebar}>
            {children}
          </Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
