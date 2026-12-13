// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { ApprovalRequest, InboxItem } from '../../lib/api/approvals';
import type { ContentApprovalPreview } from '../../lib/api/content-approvals';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/approvals/inbox',
}));
vi.mock('../../app/(shell)/approvals/actions', () => ({
  decideAction: vi.fn(),
  cancelRequestAction: vi.fn(),
  submitRequestAction: vi.fn(),
}));
vi.mock('../files/actions', () => ({ downloadLinkAction: vi.fn() }));

import { downloadLinkAction } from '../files/actions';
import { ContentApprovalPreviewView } from './content-preview';
import { InboxView } from './inbox-view';

const wrap = (ui: ReactNode, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'en' ? en : ar}
      onError={(e) => {
        throw e;
      }}
    >
      <ToastProvider>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </ToastProvider>
    </NextIntlClientProvider>,
  );

const sub = { membershipId: 'm-sub', displayName: 'Sam Submitter' };
const HASH = 'a'.repeat(64);

const request = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'req-1',
  status: 'pending',
  resourceType: 'content_post',
  resourceId: 'p-1',
  resourceRevision: 3,
  templateId: 't1',
  templateKey: 'content-default',
  templateVersion: 1,
  submitter: sub,
  currentStep: { index: 0, key: 'qa', name: 'QA review', dueAt: null },
  supersedesRequestId: null,
  createdAt: '2026-12-10T09:00:00.000Z',
  closedAt: null,
  version: 1,
  data: {},
  finalReason: null,
  closedBy: null,
  updatedAt: '2026-12-10T09:00:00.000Z',
  steps: [
    {
      id: 'step-1',
      index: 0,
      key: 'qa',
      name: 'QA review',
      status: 'active',
      rule: { mode: 'any' },
      activationResult: null,
      ruleResult: null,
      exceptionRouted: false,
      unroutable: false,
      activatedAt: null,
      dueAt: null,
      completedAt: null,
      remindedAt: null,
      escalatedAt: null,
      approvers: [
        {
          membershipId: 'm-me',
          displayName: 'Mona QA',
          source: 'resolved',
          status: 'pending',
          decision: null,
        },
      ],
    },
  ],
  decisions: [],
  revisions: [],
  progress: { completed: 0, total: 1 },
  my: { canDecide: true, approverMembershipId: 'm-me', viaDelegationId: null, canCancel: false },
  ...over,
});

const preview = (over: Partial<ContentApprovalPreview> = {}): ContentApprovalPreview => ({
  request: request(),
  requestId: 'req-1',
  requestStatus: 'pending',
  post: {
    id: 'p-1',
    brandId: 'b-1',
    brandName: 'Acme',
    title: 'Live title',
    status: 'in_review',
    revision: 3,
    stale: false,
  },
  version: {
    id: 'v-1',
    versionNo: 2,
    revision: 3,
    contentHash: HASH,
    verified: true,
    frozenAt: '2026-12-10T08:00:00.000Z',
    frozenBy: { membershipId: 'm-sub', displayName: 'Sam Submitter' },
  },
  snapshot: {
    schema: 1,
    postId: 'p-1',
    brandId: 'b-1',
    revision: 3,
    title: 'Frozen title',
    brief: 'Launch brief',
    caption: 'Base caption text',
    variants: [
      {
        socialAccountId: 's-1',
        provider: 'instagram',
        accountType: 'business',
        accountName: 'Acme IG',
        copy: 'Instagram copy\nsecond line',
        media: [
          {
            assetId: 'a-1',
            assetVersionId: 'av-1',
            versionNo: 4,
            fileId: 'f-1',
            fileName: 'hero.png',
            mimeType: 'image/png',
            sizeBytes: 20480,
            sha256: 'b'.repeat(64),
            kind: 'image',
          },
        ],
      },
      {
        socialAccountId: 's-2',
        provider: 'x',
        accountType: 'profile',
        accountName: 'Acme X',
        copy: 'Short X copy',
        media: [],
      },
    ],
  },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ContentApprovalPreviewView', () => {
  it('renders the frozen snapshot per channel, not the live post', () => {
    wrap(<ContentApprovalPreviewView preview={preview()} />);
    expect(screen.getByTestId('content-title')).toHaveTextContent('Frozen title');
    expect(screen.queryByText('Live title')).toBeNull();
    expect(screen.getByTestId('content-version')).toHaveTextContent('Version 2');
    expect(screen.getByTestId('base-caption')).toHaveTextContent('Base caption text');
    const variants = screen.getAllByTestId('frozen-variant');
    expect(variants).toHaveLength(2);
    expect(within(variants[0]!).getByTestId('variant-copy')).toHaveTextContent('Instagram copy');
    expect(within(variants[0]!).getByTestId('frozen-media')).toHaveTextContent('hero.png');
    expect(within(variants[0]!).getByTestId('frozen-media')).toHaveTextContent('asset version 4');
    expect(within(variants[1]!).getByText('No media on this channel.')).toBeInTheDocument();
    expect(screen.getByTestId('content-hash')).toHaveTextContent('a'.repeat(16));
    expect(screen.getByTestId('verified-badge')).toBeInTheDocument();
    expect(screen.queryByTestId('stale-banner')).toBeNull();
    expect(screen.queryByTestId('unverified-banner')).toBeNull();
  });

  it('offers the decision of the active step to the approver', () => {
    wrap(<ContentApprovalPreviewView preview={preview()} />);
    expect(screen.getByTestId('decision-panel')).toBeInTheDocument();
  });

  it('warns when the post moved on and when the fingerprint does not match', () => {
    const p = preview();
    wrap(
      <ContentApprovalPreviewView
        preview={{
          ...p,
          post: { ...p.post, stale: true },
          version: { ...p.version, verified: false },
        }}
      />,
    );
    expect(screen.getByTestId('stale-banner')).toHaveTextContent('frozen version');
    expect(screen.getByTestId('unverified-banner')).toHaveAttribute('role', 'alert');
    expect(screen.queryByTestId('verified-badge')).toBeNull();
  });

  it('a viewer who is not asked to decide sees the content and no decision', () => {
    wrap(<ContentApprovalPreviewView preview={preview({ request: null })} />);
    expect(screen.getAllByTestId('frozen-variant')).toHaveLength(2);
    expect(screen.queryByTestId('decision-panel')).toBeNull();
    expect(screen.getByText(/not asked to decide/)).toBeInTheDocument();
  });

  it('opens a media file through a download link and says so when it cannot', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    vi.mocked(downloadLinkAction).mockResolvedValueOnce({
      ok: true,
      data: {
        url: 'https://files.test/hero.png',
        expiresAt: '2026-12-10T09:00:00.000Z',
        fileName: 'hero.png',
        mimeType: 'image/png',
        sizeBytes: 20480,
      },
    } as never);
    wrap(<ContentApprovalPreviewView preview={preview()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open file hero.png' }));
    expect(downloadLinkAction).toHaveBeenCalledWith('f-1');
    expect(open).toHaveBeenCalledWith(
      'https://files.test/hero.png',
      '_blank',
      'noopener,noreferrer',
    );

    vi.mocked(downloadLinkAction).mockResolvedValueOnce({
      ok: false,
      error: { status: 409, code: 'FILE_NOT_CLEAN', message: 'x' },
    } as never);
    await userEvent.click(screen.getByRole('button', { name: 'Open file hero.png' }));
    expect(await screen.findByText(/could not be opened/)).toBeInTheDocument();
    open.mockRestore();
  });

  it('is translated and right-to-left friendly in Arabic', () => {
    wrap(<ContentApprovalPreviewView preview={preview()} />, 'ar');
    expect(screen.getByTestId('content-version')).toHaveTextContent('الإصدار 2');
    expect(screen.getByText('مطابق للإصدار المجمّد')).toBeInTheDocument();
    for (const el of screen.getAllByTestId('variant-copy'))
      expect(el).toHaveAttribute('dir', 'auto');
  });
});

describe('InboxView with content entries', () => {
  const item: InboxItem = {
    approverMembershipId: 'm-me',
    viaDelegationId: null,
    assignedAt: '2026-12-10T10:00:00.000Z',
    request: {
      id: 'req-1',
      resourceType: 'content_post',
      resourceId: 'p-1',
      resourceRevision: 3,
      templateKey: 'content-default',
      submitter: sub,
      createdAt: '2026-12-10T09:00:00.000Z',
    },
    step: { id: 'step-1', index: 0, key: 'qa', name: 'QA review', dueAt: null, overdue: false },
  };
  const filters = { overdue: false, resourceType: '', cursor: '' };

  it('describes a content entry and links to the exact-version preview', () => {
    wrap(
      <InboxView
        items={[item]}
        nextCursor={null}
        filters={filters}
        resourceTypes={['content_post']}
        contentSummaries={[
          {
            requestId: 'req-1',
            postId: 'p-1',
            title: 'Spring launch',
            brandId: 'b-1',
            brandName: 'Acme',
            versionNo: 2,
            channels: [
              { provider: 'instagram', accountName: 'Acme IG' },
              { provider: 'x', accountName: 'Acme X' },
            ],
            stale: false,
          },
        ]}
      />,
    );
    const link = screen.getByTestId('inbox-open');
    expect(link).toHaveTextContent('Spring launch');
    expect(link).toHaveAttribute('href', '/approvals/content/req-1');
    expect(screen.getByTestId('inbox-content-kind')).toHaveTextContent('Content');
    expect(screen.getByTestId('inbox-item')).toHaveTextContent('Acme · version 2 · 2 channels');
  });

  it('keeps the plain entry when the content could not be described', () => {
    wrap(<InboxView items={[item]} nextCursor={null} filters={filters} resourceTypes={[]} />);
    expect(screen.getByTestId('inbox-open')).toHaveAttribute('href', '/approvals/requests/req-1');
    expect(screen.queryByTestId('inbox-content-kind')).toBeNull();
  });
});
