'use client';

import { useLocale } from 'next-intl';
import { useMemo } from 'react';
import type { Locale } from '../i18n/config';
import { createFormat, type Formatter } from './format';

/** Localized number/date helpers bound to the active locale. */
export function useFormat(): Formatter {
  const locale = useLocale() as Locale;
  return useMemo(() => createFormat(locale), [locale]);
}
