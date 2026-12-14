// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import en from '../../../../messages/en.json';
import { LoginView } from './login-view';

vi.mock('../../../lib/prefs-context', () => ({
  usePrefs: () => ({
    theme: 'light',
    locale: 'en',
    sidebar: 'expanded',
    toggleTheme: vi.fn(),
    toggleLocale: vi.fn(),
    toggleSidebar: vi.fn(),
  }),
}));

function view(props: Parameters<typeof LoginView>[0] = {}) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <LoginView {...props} />
    </NextIntlClientProvider>,
  );
}

describe('LoginView account links', () => {
  it('opens the identity provider reset form from "Forgot password?"', () => {
    view();
    expect(screen.getByRole('link', { name: 'Forgot password?' })).toHaveAttribute(
      'href',
      '/auth/login?step=reset',
    );
  });

  it('hides "Create an account" by default (self-registration is off)', () => {
    view();
    expect(screen.queryByRole('link', { name: 'Create an account' })).toBeNull();
  });

  it('shows "Create an account" only when registration is enabled', () => {
    view({ registrationEnabled: true });
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/auth/login?step=register',
    );
  });
});
