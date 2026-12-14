import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Providers } from '../components/providers';
import { NavProgress } from '../components/shell/nav-progress';
import { dirOf, type Locale } from '../i18n/config';
import { getOptionalSession } from '../lib/session';
import { getServerPrefs } from '../lib/server-prefs';
import './globals.css';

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
    <html lang={locale} dir={dirOf(locale)} data-theme={prefs.theme}>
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
