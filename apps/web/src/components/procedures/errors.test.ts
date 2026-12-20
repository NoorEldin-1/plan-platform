import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import { procedureErrorMessage } from './errors';

const translators = (locale: 'en' | 'ar') => {
  const messages = locale === 'en' ? en : ar;
  const t = createTranslator({ locale, messages, namespace: 'procedures.tab' });
  const r = createTranslator({ locale, messages, namespace: 'procedures.roles' });
  return {
    t: (k: string, v?: Record<string, string>) => t(k as 'failed', v),
    role: (k: string) => r(k as 'qa'),
  };
};

const notOwner = {
  code: 'STAGE_NOT_OWNER',
  message: 'Only the tech_lead holder of S3 or a project manager may work on this stage',
  details: { code: 'S3', ownerRole: 'tech_lead' },
};

describe('procedureErrorMessage', () => {
  it('explains a refused stage command in Arabic with the owner role', () => {
    const { t, role } = translators('ar');
    expect(procedureErrorMessage(notOwner, t, role, 'ar')).toBe(
      'هذه المرحلة يعمل عليها صاحبها (القائد التقني) أو من يدير المشروع.',
    );
  });

  it('explains it in English too', () => {
    const { t, role } = translators('en');
    expect(procedureErrorMessage(notOwner, t, role, 'en')).toBe(
      'Only the stage owner (Tech lead) or a project manager can work on this stage.',
    );
  });

  it('maps the other stage codes, never showing the English API text in Arabic', () => {
    const { t, role } = translators('ar');
    const locked = { code: 'STAGE_LOCKED', message: 'locked', details: { blockedBy: 'G1' } };
    expect(procedureErrorMessage(locked, t, role, 'ar')).toContain('G1');
    for (const code of ['STAGE_NOT_READY', 'STAGE_DONE', 'INVALID_STATE', 'FORBIDDEN']) {
      const msg = procedureErrorMessage({ code, message: 'English text' }, t, role, 'ar');
      expect(msg).not.toContain('English');
      expect(msg).toMatch(/[\u0600-\u06FF]/);
    }
    expect(procedureErrorMessage({ code: 'OTHER', message: 'Access denied' }, t, role, 'ar')).toBe(
      'لم يتم حفظ التغيير',
    );
  });

  it('keeps the API text for unknown codes in English', () => {
    const { t, role } = translators('en');
    expect(procedureErrorMessage({ code: 'VALIDATION', message: 'Bad url' }, t, role, 'en')).toBe(
      'Bad url',
    );
  });
});
