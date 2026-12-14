// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { InvitePreview } from '../../app/(bare)/invites/_lib/api';
import { InviteView, type InviteViewProps } from './invite-view';

const accept = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('../../app/(bare)/invites/actions', () => ({
  acceptInviteAction: accept,
  createInvitationAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../../lib/prefs-context', () => ({
  usePrefs: () => ({
    theme: 'light',
    locale: 'en',
    sidebar: 'expanded',
    toggleTheme: vi.fn(),
    toggleLocale: vi.fn(),
    toggleSidebar: vi.fn(),
  }),
}));

const preview: InvitePreview = {
  status: 'pending',
  organization: { name: 'Nile Digital Agency' },
  invitedBy: { name: 'Roger Hummer' },
  role: { key: 'employee', name: 'Employee' },
  scope: { type: 'department', name: 'Operations' },
  email: 'n•••@orga.test',
  expiresAt: '2026-12-17T00:00:00.000Z',
};

function view(props: Partial<InviteViewProps> = {}, locale: 'en' | 'ar' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
      <ToastProvider>
        <InviteView
          token="tok123"
          initialScreen="accept"
          preview={preview}
          viewer={{ email: 'newhire@orga.test', csrfToken: 'csrf' }}
          signedIn
          {...props}
        />
      </ToastProvider>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  accept.mockReset();
  router.push.mockReset();
  router.refresh.mockReset();
});

describe('InviteView', () => {
  it('shows the invitation facts and the account the invitee is signed in with', () => {
    view();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Roger Hummer invited you to join Nile Digital Agency',
    );
    expect(screen.getByText('Employee')).toBeInTheDocument();
    expect(screen.getByText('Department: Operations')).toBeInTheDocument();
    expect(screen.getByText('n•••@orga.test')).toBeInTheDocument();
    expect(screen.getByText('newhire@orga.test')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept invitation' })).toBeEnabled();
  });

  it('signed out: offers sign-in with a returnTo that comes back to the invitation', () => {
    view({ initialScreen: 'signin', viewer: null, signedIn: false });
    const link = screen.getByRole('link', { name: /Sign in to accept/ });
    expect(link).toHaveAttribute('href', '/auth/login?returnTo=%2Finvites%2Ftok123');
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).toBeNull();
  });

  it('signed out: offers account creation (with the invited address) only while registration is enabled', () => {
    const { unmount } = view({ initialScreen: 'signin', viewer: null, signedIn: false });
    expect(screen.queryByRole('link', { name: /Create one with this e-mail/ })).toBeNull();
    unmount();
    view({
      initialScreen: 'signin',
      viewer: null,
      signedIn: false,
      registrationEnabled: true,
      preview: { ...preview, email: 'new@orga.test' },
    });
    const link = screen.getByRole('link', { name: /Create one with this e-mail/ });
    expect(link).toHaveAttribute(
      'href',
      '/auth/login?step=register&returnTo=%2Finvites%2Ftok123&login_hint=new%40orga.test',
    );
  });

  it('accepting joins the organization, remembers it and goes to the dashboard', async () => {
    accept.mockResolvedValue({
      ok: true,
      data: {
        organizationId: 'org-1',
        organizationName: 'Nile Digital Agency',
        membershipId: 'm',
        role: { key: 'employee', name: 'Employee' },
        scope: { type: 'department', id: 'd' },
      },
    });
    view();
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/dashboard'));
    expect(accept).toHaveBeenCalledWith('tok123');
    expect(document.cookie).toContain('plan-org=org-1');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Welcome to Nile Digital Agency',
    );
  });

  it.each([
    ['INVITATION_EMAIL_MISMATCH', 403, 'Signed in with a different e-mail'],
    ['EMAIL_NOT_VERIFIED', 403, 'Verify your e-mail first'],
    ['ALREADY_MEMBER', 409, 'You are already a member'],
    ['INVITATION_EXPIRED', 410, 'This invitation has expired'],
    ['INVITATION_REVOKED', 410, 'This invitation is no longer valid'],
    ['INVITATION_ALREADY_USED', 410, 'This invitation was already used'],
    ['INVITATION_NOT_FOUND', 404, 'This invitation link is not valid'],
  ])('%s from the API shows its own state', async (code, status, heading) => {
    accept.mockResolvedValue({ ok: false, error: { status, code, message: 'x' } });
    view();
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(heading),
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it('a generic failure keeps the button and shows an alert', async () => {
    accept.mockResolvedValue({
      ok: false,
      error: { status: 503, code: 'UNAVAILABLE', message: 'x' },
    });
    view();
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be accepted');
    expect(screen.getByRole('button', { name: 'Accept invitation' })).toBeEnabled();
  });

  it('wrong account: explains and offers to sign out, without an accept button', () => {
    view({ initialScreen: 'wrong', viewer: { email: 'sarah@nile.agency', csrfToken: 'c' } });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Signed in with a different e-mail',
    );
    expect(screen.getByText(/sarah@nile\.agency/, { selector: 'p' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Sign out and use the invited e-mail/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).toBeNull();
  });

  it.each([
    ['expired', 'This invitation has expired'],
    ['revoked', 'This invitation is no longer valid'],
    ['used', 'This invitation was already used'],
    ['notfound', 'This invitation link is not valid'],
    ['unavailable', 'We could not load this invitation'],
  ] as const)('%s state', (initialScreen, heading) => {
    view({
      initialScreen,
      preview: initialScreen === 'notfound' || initialScreen === 'unavailable' ? null : preview,
      viewer: null,
      signedIn: false,
    });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(heading);
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).toBeNull();
  });

  it('renders in Arabic', () => {
    view({}, 'ar');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'دعاك Roger Hummer للانضمام إلى Nile Digital Agency',
    );
    expect(screen.getByRole('button', { name: 'قبول الدعوة' })).toBeInTheDocument();
    expect(screen.getByText('موظف')).toBeInTheDocument();
  });

  it('never prints the token on the page', () => {
    const { container } = view();
    expect(container.textContent).not.toContain('tok123');
  });
});
