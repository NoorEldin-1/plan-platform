// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import messages from '../../../messages/en.json';
import { createFormat } from '../../lib/format';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async (ns: string) => {
    const get = (key: string, values?: Record<string, unknown>) => {
      const parts = `${ns}.${key}`.split('.');
      let node: unknown = messages;
      for (const p of parts) node = (node as Record<string, unknown>)?.[p];
      return typeof node === 'string'
        ? node.replace(/\{(\w+)\}/g, (_, k: string) => String(values?.[k] ?? ''))
        : key;
    };
    return get;
  },
}));
vi.mock('../../lib/server-format', () => ({ getFormat: async () => createFormat('en') }));

const { FilterBar } = await import('./executive-dashboard');

async function renderBar(basePath?: string) {
  const ui = await FilterBar({
    filters: { from: '2026-12-01', to: '2026-12-12', departmentId: undefined },
    today: '2026-12-14',
    departments: [{ id: 'd1', name: 'Design' }],
    projects: [],
    generatedAt: '2026-12-14T10:00:00Z',
    timeZone: 'UTC',
    locale: 'en',
    basePath,
  });
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe('executive FilterBar', () => {
  it('targets /executive by default', async () => {
    await renderBar();
    const form = screen.getByRole('form', { name: /filters/i });
    expect(form).toHaveAttribute('action', '/executive');
    expect(screen.getByRole('link', { name: /reset/i })).toHaveAttribute('href', '/executive');
  });

  it('on the home route the form, Reset and the presets all stay on /dashboard and keep the filters', async () => {
    await renderBar('/dashboard');
    const form = screen.getByRole('form', { name: /filters/i });
    expect(form).toHaveAttribute('action', '/dashboard');
    expect(screen.getByRole('link', { name: /reset/i })).toHaveAttribute('href', '/dashboard');
    const presets = screen.getByRole('group', { name: messages.executive.filters.presets });
    for (const a of within(presets).getAllByRole('link')) {
      expect(a.getAttribute('href')).toMatch(/^\/dashboard\?from=\d{4}-\d{2}-\d{2}&to=2026-12-14$/);
    }
    // The current filters are posted by the controls as hidden inputs.
    expect(form.querySelector('input[name="from"]')).toHaveValue('2026-12-01');
    expect(form.querySelector('input[name="to"]')).toHaveValue('2026-12-12');
  });
});
