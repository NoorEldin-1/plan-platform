import { describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'next-intl';
import ar from '../../../../../../messages/ar.json';
import en from '../../../../../../messages/en.json';

let locale: 'en' | 'ar' = 'en';
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale,
      messages: locale === 'en' ? en : ar,
      namespace: namespace as 'portal',
    }),
}));
vi.mock('../../../../../lib/api/portal.server', () => ({}));
vi.mock('../../../../../components/portal/portal-project-view', () => ({}));

const { generateMetadata } = await import('./page');

describe('client portal project page title', () => {
  it('is a translated word, never the raw message key', async () => {
    locale = 'en';
    expect(await generateMetadata()).toEqual({ title: 'Project' });
    locale = 'ar';
    expect(await generateMetadata()).toEqual({ title: 'المشروع' });
  });
});
