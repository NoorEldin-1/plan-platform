import 'server-only';
import { getLocale } from 'next-intl/server';
import type { Locale } from '../i18n/config';
import { createFormat, type Formatter } from './format';

export async function getFormat(): Promise<Formatter> {
  return createFormat((await getLocale()) as Locale);
}
