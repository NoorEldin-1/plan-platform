// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import { InviteMemberDialog, type InviteMemberDialogProps } from './invite-member-dialog';

vi.mock('server-only', () => ({}));
vi.mock('../../app/(bare)/invites/actions', () => ({
  acceptInviteAction: vi.fn(),
  createInvitationAction: vi.fn(),
}));

const roles = [
  { id: 'r-owner', key: 'owner', name: 'Owner', isSystem: true },
  { id: 'r-exec', key: 'executive', name: 'Executive', isSystem: true },
  { id: 'r-emp', key: 'employee', name: 'Employee', isSystem: true },
  { id: 'r-client', key: 'client', name: 'Client', isSystem: true },
];
const departments = [{ id: 'd1', name: 'Operations' }];

function mount(props: Partial<InviteMemberDialogProps> = {}, locale: 'en' | 'ar' = 'en') {
  const onInvite = vi.fn(async (input) => ({
    ok: true as const,
    data: {
      id: 'i1',
      email: input.email,
      inviteLink: 'http://localhost:3000/invites/abcTOKEN',
      expiresAt: '2026-12-17T00:00:00Z',
    },
  }));
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
      <ToastProvider>
        <InviteMemberDialog
          open
          onClose={() => undefined}
          roles={roles}
          departments={departments}
          onInvite={onInvite}
          {...props}
        />
      </ToastProvider>
    </NextIntlClientProvider>,
  );
  return { onInvite };
}

async function choose(label: RegExp, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

describe('InviteMemberDialog', () => {
  it('only lists roles that can be offered by invitation', async () => {
    mount();
    fireEvent.click(screen.getByRole('combobox', { name: /Role/ }));
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options).toEqual(['Executive', 'Employee']); // no owner (ownership transfer), no client (project scope only)
  });

  it('offers a guest role only while the organization allows guest invitations', async () => {
    const guest = {
      id: 'r-ext',
      key: 'external',
      name: 'External viewer',
      isSystem: false,
      permissions: ['client.portal_access'],
    };
    mount({ roles: [...roles, guest] });
    fireEvent.click(screen.getByRole('combobox', { name: /Role/ }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toContain(
      'External viewer',
    );
  });

  it('hides guest roles and says why when guest invitations are turned off', async () => {
    const guest = {
      id: 'r-ext',
      key: 'external',
      name: 'External viewer',
      isSystem: false,
      permissions: ['client.portal_access'],
    };
    mount({ roles: [...roles, guest], allowGuests: false });
    fireEvent.click(screen.getByRole('combobox', { name: /Role/ }));
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options).toEqual(['Executive', 'Employee']);
    expect(screen.getByText(/turned guest invitations off/)).toBeInTheDocument();
  });

  it('keeps the send button disabled until a role is chosen and rejects a bad e-mail', async () => {
    const { onInvite } = mount();
    expect(screen.getByRole('button', { name: 'Send invitation' })).toBeDisabled();
    await choose(/Role/, 'Executive');
    fireEvent.change(screen.getByPlaceholderText('name@company.com'), {
      target: { value: 'nope' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByText('Enter a valid email address.')).toBeInTheDocument();
    expect(onInvite).not.toHaveBeenCalled();
  });

  it('offers Employee only to an inviter who is no owner, and says who gives the other roles', async () => {
    mount({ byOwner: false });
    expect(
      screen.getByText('You can invite employees. Other roles are given by an organization owner.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox', { name: /Role/ }));
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options.filter((o) => o !== 'Choose a role')).toEqual(['Employee']);
  });

  it('sends the normalized request with the role scope, then shows the one-time link', async () => {
    const { onInvite } = mount();
    fireEvent.change(screen.getByPlaceholderText('name@company.com'), {
      target: { value: '  New.Hire@Example.com ' },
    });
    await choose(/Role/, 'Employee'); // employees can only be granted in a department
    await choose(/Choose a department/, 'Operations');
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    await waitFor(() => expect(onInvite).toHaveBeenCalledTimes(1));
    expect(onInvite).toHaveBeenCalledWith({
      email: 'new.hire@example.com',
      roleId: 'r-emp',
      scope: { type: 'department', id: 'd1' },
      expiresInDays: 7,
    });
    expect(await screen.findByTestId('invite-link')).toHaveValue(
      'http://localhost:3000/invites/abcTOKEN',
    );
    expect(screen.getByText('Invitation created for new.hire@example.com')).toBeInTheDocument();
  });

  it('a studio role can be invited for the whole organization (brand membership decides the brands)', async () => {
    const mkt = {
      id: 'r-mkt',
      key: 'marketing_manager',
      name: 'Marketing Manager',
      isSystem: true,
    };
    const { onInvite } = mount({ roles: [...roles, mkt], workspaces: [] });
    fireEvent.change(screen.getByPlaceholderText('name@company.com'), {
      target: { value: 'mkt@example.com' },
    });
    await choose(/Role/, 'Marketing Manager');
    expect(screen.queryByRole('combobox', { name: /Choose a workspace/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    await waitFor(() => expect(onInvite).toHaveBeenCalled());
    expect(onInvite.mock.calls[0]![0]).toMatchObject({
      roleId: 'r-mkt',
      scope: { type: 'organization' },
    });
  });

  it('an organization-wide role needs no department', async () => {
    const { onInvite } = mount();
    fireEvent.change(screen.getByPlaceholderText('name@company.com'), {
      target: { value: 'ceo@example.com' },
    });
    await choose(/Role/, 'Executive');
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    await waitFor(() => expect(onInvite).toHaveBeenCalled());
    expect(onInvite.mock.calls[0]![0]).toMatchObject({
      roleId: 'r-exec',
      scope: { type: 'organization' },
    });
  });

  it('shows the API error inline and stays open', async () => {
    const onInvite = vi.fn(async () => ({
      ok: false as const,
      error: { status: 409, code: 'ALREADY_MEMBER', message: 'x' },
    }));
    mount({ onInvite });
    fireEvent.change(screen.getByPlaceholderText('name@company.com'), {
      target: { value: 'ceo@example.com' },
    });
    await choose(/Role/, 'Executive');
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This person is already a member.');
    expect(screen.queryByTestId('invite-link')).toBeNull();
  });

  it('is available in Arabic', () => {
    mount({}, 'ar');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'دعوة عضو' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'إرسال الدعوة' })).toBeInTheDocument();
  });
});
