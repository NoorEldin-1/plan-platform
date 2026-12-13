'use client';

import { useTranslations } from 'next-intl';
import { humanize } from '../../lib/api/studio-social';

/** Translated provider and account-type names; a value without a translation falls back to a readable form. */
export function useStudioLabels() {
  const t = useTranslations('studioHub.accounts');
  return {
    provider: (p: string): string => (t.has(`provider.${p}`) ? t(`provider.${p}`) : humanize(p)),
    accountType: (a: string): string =>
      t.has(`accountType.${a}`) ? t(`accountType.${a}`) : humanize(a),
  };
}
