import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { COOKIES } from '../lib/prefs';
import { defaultLocale, isLocale } from './config';

export default getRequestConfig(async () => {
  const store = await cookies();
  const fromCookie = store.get(COOKIES.locale)?.value;
  const locale = isLocale(fromCookie) ? fromCookie : defaultLocale;
  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
