// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import { useResourceTypeLabel } from './resource-type';

function Probe({ type }: { type: string }) {
  return <span data-testid="label">{useResourceTypeLabel()(type)}</span>;
}
const wrap = (type: string, locale: 'en' | 'ar') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <Probe type={type} />
    </NextIntlClientProvider>,
  );

describe('useResourceTypeLabel', () => {
  it('reads known types as words in both languages', () => {
    wrap('leave_request', 'en');
    expect(screen.getByTestId('label')).toHaveTextContent('Leave request');
  });
  it('reads Arabic labels', () => {
    wrap('timesheet', 'ar');
    expect(screen.getByTestId('label')).toHaveTextContent('جدول وقت');
  });
  it('falls back to the key for an unknown type', () => {
    wrap('purchase', 'en');
    expect(screen.getByTestId('label')).toHaveTextContent('purchase');
  });
});
