// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { ProfileItem, ProjectProfile } from '../../lib/api/procedures';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../files/actions', () => ({
  createUploadAction: vi.fn(),
  completeUploadAction: vi.fn(),
  getFileAction: vi.fn(),
  downloadLinkAction: vi.fn(),
  listFilesAction: vi.fn(),
}));
vi.mock('../../app/(shell)/projects/[id]/profile/actions', () => ({
  createCredentialAction: vi.fn(),
  createEnvironmentAction: vi.fn(),
  updateEnvironmentAction: vi.fn(),
  deleteCredentialAction: vi.fn(),
  deleteEnvironmentAction: vi.fn(),
  revealCredentialAction: vi.fn(),
  saveProfileItemAction: vi.fn(),
  deleteProfileItemAction: vi.fn(),
}));

import {
  deleteEnvironmentAction,
  deleteProfileItemAction,
  saveProfileItemAction,
} from '../../app/(shell)/projects/[id]/profile/actions';
import { ProfileView } from './profile-view';

const item = (over: Partial<ProfileItem>): ProfileItem => ({
  source: 'manual',
  id: 'i1',
  notes: '',
  stageCode: null,
  stageName: null,
  stageNameAr: null,
  key: 'i1',
  name: 'Pricing rules',
  nameAr: 'Pricing rules',
  linkKind: 'url',
  url: 'https://docs.example.com/pricing',
  knowledge: null,
  file: null,
  ...over,
});
const profile = (over: Partial<ProjectProfile> = {}): ProjectProfile => ({
  projectId: 'p1',
  access: 'full',
  environments: [
    {
      id: 'e1',
      kind: 'staging',
      label: 'Staging',
      url: 'https://staging.example.com',
      requiresLogin: true,
      notes: 'Reset nightly',
      position: 0,
      credentials: [{ id: 'c1', label: 'QA admin', username: 'qa@example.com', updatedAt: '' }],
    },
  ],
  sections: {
    structure: [
      item({
        source: 'stage',
        id: null,
        key: 'erd',
        stageCode: 'S3',
        stageName: 'Design',
        stageNameAr: 'التصميم',
        name: 'ERD',
        nameAr: 'مخطط البيانات',
      }),
    ],
    logic: [item({ notes: 'Agreed with the client' })],
    environments: [],
    marketing: [],
  },
  can: { manage: true, reveal: true },
  ...over,
});
const wrap = (p: ProjectProfile, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>
        <ConfirmProvider>
          <ProfileView profile={p} locale={locale} />
        </ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

describe('ProfileView', () => {
  afterEach(() => vi.clearAllMocks());

  it('marks what comes from a stage, and lets only items added by hand be changed', () => {
    wrap(profile());
    const stage = screen.getByTestId('profile-item-S3-erd');
    expect(stage.textContent).toContain('From stage S3 Design');
    expect(within(stage).queryByTestId('item-edit')).toBeNull();
    const manual = screen.getByTestId('profile-item-i1');
    expect(within(manual).getByRole('link').getAttribute('href')).toBe(
      'https://docs.example.com/pricing',
    );
    expect(within(manual).getByTestId('item-edit')).toBeTruthy();
  });

  it('offers no changes to somebody who only reads', () => {
    wrap(profile({ can: { manage: false, reveal: false } }));
    for (const id of ['item-add-logic', 'item-edit', 'item-delete', 'env-add', 'env-edit'])
      expect(screen.queryByTestId(id), id).toBeNull();
    expect(screen.getByTestId('section-empty-marketing').textContent).toBe('Nothing here yet.');
  });

  it('adds a note without a link, and says what is missing first', async () => {
    vi.mocked(saveProfileItemAction).mockResolvedValue({ ok: true, data: item({}) });
    wrap(profile());
    await userEvent.click(screen.getByTestId('item-add-marketing'));
    await userEvent.click(screen.getByTestId('item-save'));
    expect(screen.getByText('Write a title.')).toBeTruthy();
    await userEvent.type(screen.getByTestId('item-title'), 'Tagline');
    await userEvent.click(screen.getByTestId('item-save'));
    expect(screen.getByText('Write an address that starts with https://')).toBeTruthy();
    expect(saveProfileItemAction).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Note only' }));
    await userEvent.type(screen.getByTestId('item-notes'), 'Plan less');
    await userEvent.click(screen.getByTestId('item-save'));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(saveProfileItemAction).toHaveBeenCalledWith('p1', null, {
      section: 'marketing',
      title: 'Tagline',
      url: null,
      fileId: null,
      notes: 'Plan less',
    });
  });

  it('asks before an item or an environment is deleted', async () => {
    vi.mocked(deleteProfileItemAction).mockResolvedValue({ ok: true, data: null });
    wrap(profile());
    await userEvent.click(screen.getByTestId('env-delete'));
    expect(screen.getByText(/test accounts are deleted with it/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deleteEnvironmentAction).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('item-delete'));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Pricing rules?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteProfileItemAction).toHaveBeenCalledWith('p1', 'i1'));
  });

  it('reads in Arabic', () => {
    wrap(profile(), 'ar');
    expect(screen.getByTestId('profile-item-S3-erd').textContent).toContain('مخطط البيانات');
    expect(screen.getByTestId('profile-section-marketing').textContent).toContain('التسويق');
  });
});
