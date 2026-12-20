// @vitest-environment jsdom
import { pickDateTime, pickValue } from '../../test/controls';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type {
  ApprovalRequest,
  ApprovalTemplateDetail,
  Delegation,
  InboxItem,
  TemplateDefinition,
} from '../../lib/api/approvals';

const refresh = vi.fn();
const replace = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace, push }),
  usePathname: () => '/approvals/inbox',
}));
vi.mock('../../app/(shell)/approvals/actions', () => ({
  decideAction: vi.fn(),
  cancelRequestAction: vi.fn(),
  submitRequestAction: vi.fn(),
  createTemplateAction: vi.fn(),
  publishTemplateVersionAction: vi.fn(),
  archiveTemplateAction: vi.fn(),
  createDelegationAction: vi.fn(),
  revokeDelegationAction: vi.fn(),
}));
const onCreated = vi.fn();
vi.mock('../notifications/notifications-provider', () => ({
  useNotifications: () => ({ onCreated }),
}));

import {
  createDelegationAction,
  createTemplateAction,
  decideAction,
  publishTemplateVersionAction,
  revokeDelegationAction,
  submitRequestAction,
} from '../../app/(shell)/approvals/actions';
import { DecideForm } from './decide-form';
import { DelegationsView } from './delegations-view';
import { InboxView } from './inbox-view';
import { LIVE_REFRESH_DEBOUNCE_MS, LiveRefresh } from './live-refresh';
import { RequestDetail } from './request-detail';
import { TemplateEditor } from './template-editor';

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

const me = { membershipId: 'm-me', displayName: 'Mona Approver' };
const sub = { membershipId: 'm-sub', displayName: 'Sam Submitter' };

const inboxItem = (over: Partial<InboxItem> = {}): InboxItem => ({
  approverMembershipId: 'm-me',
  viaDelegationId: null,
  assignedAt: '2026-12-10T10:00:00.000Z',
  request: {
    id: 'req-1',
    resourceType: 'purchase',
    resourceId: 'aaaaaaaa-1111-4111-8111-111111111111',
    resourceRevision: 2,
    templateKey: 'purchase',
    submitter: sub,
    createdAt: '2026-12-10T09:00:00.000Z',
  },
  step: { id: 'step-1', index: 0, key: 'qa', name: 'QA review', dueAt: null, overdue: false },
  ...over,
});

const request = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'req-2',
  status: 'pending',
  resourceType: 'purchase',
  resourceId: 'aaaaaaaa-1111-4111-8111-111111111111',
  resourceRevision: 2,
  templateId: 't1',
  templateKey: 'purchase',
  templateVersion: 1,
  submitter: sub,
  currentStep: { index: 0, key: 'qa', name: 'QA review', dueAt: null },
  supersedesRequestId: 'req-1',
  createdAt: '2026-12-10T09:00:00.000Z',
  closedAt: null,
  version: 1,
  data: { amount: 900, vendor: 'Acme' },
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
      rule: { mode: 'all' },
      activationResult: null,
      ruleResult: null,
      exceptionRouted: false,
      unroutable: false,
      activatedAt: null,
      dueAt: null,
      completedAt: null,
      remindedAt: null,
      escalatedAt: null,
      approvers: [{ ...me, source: 'resolved', status: 'pending', decision: null }],
    },
    {
      id: 'step-2',
      index: 1,
      key: 'budget',
      name: 'Budget',
      status: 'waiting',
      rule: { mode: 'quorum', required: 2 },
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
          membershipId: 'a',
          displayName: 'A',
          source: 'resolved',
          status: 'pending',
          decision: null,
        },
        {
          membershipId: 'b',
          displayName: 'B',
          source: 'resolved',
          status: 'pending',
          decision: null,
        },
        {
          membershipId: 'c',
          displayName: 'C',
          source: 'resolved',
          status: 'pending',
          decision: null,
        },
      ],
    },
  ],
  decisions: [],
  revisions: [
    {
      id: 'req-1',
      resourceRevision: 1,
      status: 'changes_requested',
      createdAt: '2026-12-09T09:00:00.000Z',
    },
    { id: 'req-2', resourceRevision: 2, status: 'pending', createdAt: '2026-12-10T09:00:00.000Z' },
  ],
  progress: { completed: 0, total: 2 },
  my: { canDecide: true, approverMembershipId: 'm-me', viaDelegationId: null, canCancel: false },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('DecideForm', () => {
  const target = { requestId: 'req-2', resourceRevision: 2, stepId: 'step-1' };

  it('approves without a reason and sends the revision and step the approver saw', async () => {
    vi.mocked(decideAction).mockResolvedValue({ ok: true, data: request() });
    const onDone = vi.fn();
    wrap(<DecideForm target={target} onDone={onDone} onReload={vi.fn()} />);
    await userEvent.click(screen.getByTestId('decision-submit'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(decideAction).toHaveBeenCalledWith('req-2', {
      decision: 'approve',
      resourceRevision: 2,
      stepId: 'step-1',
    });
  });

  it('requires a reason to request changes or reject and sends it trimmed', async () => {
    vi.mocked(decideAction).mockResolvedValue({ ok: true, data: request() });
    wrap(<DecideForm target={target} onDone={vi.fn()} onReload={vi.fn()} />);
    await userEvent.click(screen.getByTestId('decision-request_changes'));
    expect(screen.getByTestId('decision-submit')).toBeDisabled();
    await userEvent.type(screen.getByTestId('decision-reason'), '  fix the total  ');
    expect(screen.getByTestId('decision-submit')).toBeEnabled();
    await userEvent.click(screen.getByTestId('decision-submit'));
    await waitFor(() =>
      expect(decideAction).toHaveBeenCalledWith('req-2', {
        decision: 'request_changes',
        reason: 'fix the total',
        resourceRevision: 2,
        stepId: 'step-1',
      }),
    );
  });

  it('sends onBehalfOf only under a delegation', async () => {
    vi.mocked(decideAction).mockResolvedValue({ ok: true, data: request() });
    wrap(
      <DecideForm
        target={{ ...target, onBehalfOf: 'm-boss' }}
        onDone={vi.fn()}
        onReload={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByTestId('decision-submit'));
    await waitFor(() =>
      expect(decideAction).toHaveBeenCalledWith(
        'req-2',
        expect.objectContaining({ onBehalfOf: 'm-boss' }),
      ),
    );
  });

  it('shows a stale-revision error clearly, with the current revision, and offers a reload', async () => {
    vi.mocked(decideAction).mockResolvedValue({
      ok: false,
      error: {
        status: 409,
        code: 'STALE_REVISION',
        message: 'x',
        details: { currentRevision: 5 },
      },
    });
    const onDone = vi.fn();
    const onReload = vi.fn();
    wrap(<DecideForm target={target} onDone={onDone} onReload={onReload} />);
    await userEvent.click(screen.getByTestId('decision-submit'));
    const alert = await screen.findByTestId('decide-error');
    expect(alert).toHaveTextContent(/revision 5/);
    expect(alert).toHaveTextContent(/not saved/);
    expect(onDone).not.toHaveBeenCalled();
    await userEvent.click(within(alert).getByRole('button', { name: 'Reload request' }));
    expect(onReload).toHaveBeenCalled();
  });

  it.each(['REQUEST_NOT_PENDING', 'STEP_NOT_ACTIVE', 'ALREADY_DECIDED'])(
    'offers a reload for %s',
    async (code) => {
      vi.mocked(decideAction).mockResolvedValue({
        ok: false,
        error: { status: 409, code, message: 'x' },
      });
      wrap(<DecideForm target={target} onDone={vi.fn()} onReload={vi.fn()} />);
      await userEvent.click(screen.getByTestId('decision-submit'));
      const alert = await screen.findByTestId('decide-error');
      expect(within(alert).getByRole('button', { name: 'Reload request' })).toBeInTheDocument();
    },
  );

  it('shows authorization failures without a reload button', async () => {
    vi.mocked(decideAction).mockResolvedValue({
      ok: false,
      error: { status: 403, code: 'SELF_APPROVAL', message: 'x' },
    });
    wrap(<DecideForm target={target} onDone={vi.fn()} onReload={vi.fn()} />);
    await userEvent.click(screen.getByTestId('decision-submit'));
    const alert = await screen.findByTestId('decide-error');
    expect(alert).toHaveTextContent(/separation of duties/);
    expect(within(alert).queryByRole('button')).toBeNull();
  });
});

describe('InboxView', () => {
  const filters = { overdue: false, resourceType: '', cursor: '' };

  it('lists waiting requests and decides from a dialog with the item revision and step', async () => {
    vi.mocked(decideAction).mockResolvedValue({ ok: true, data: request() });
    wrap(
      <InboxView
        items={[inboxItem()]}
        nextCursor={null}
        filters={filters}
        resourceTypes={['purchase']}
      />,
    );
    const row = screen.getByTestId('inbox-item');
    expect(row).toHaveTextContent('purchase');
    expect(row).toHaveTextContent('Sam Submitter');
    expect(row).toHaveTextContent('Rev 2');
    await userEvent.click(within(row).getByTestId('inbox-reject'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('decision-reject')).toBeChecked();
    await userEvent.type(within(dialog).getByTestId('decision-reason'), 'too expensive');
    await userEvent.click(within(dialog).getByTestId('decision-submit'));
    await waitFor(() =>
      expect(decideAction).toHaveBeenCalledWith('req-1', {
        decision: 'reject',
        reason: 'too expensive',
        resourceRevision: 2,
        stepId: 'step-1',
      }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('names procedure gates by project and gate in the UI language, with a link to the Procedure tab', () => {
    const gate = inboxItem({
      request: {
        ...inboxItem().request,
        resourceType: 'procedure_gate',
        templateKey: 'procedure_gate',
        subject: {
          title: 'HRSD Portal',
          titleAr: 'بوابة HRSD',
          detail: 'G1 Management approval',
          detailAr: 'G1 اعتماد الإدارة',
          link: '/projects/p-1/procedure',
        },
      },
      step: { ...inboxItem().step, name: 'G1 Management approval' },
    });
    const { unmount } = wrap(
      <InboxView items={[gate]} nextCursor={null} filters={filters} resourceTypes={[]} />,
      'ar',
    );
    const row = screen.getByTestId('inbox-item');
    expect(within(row).getByTestId('inbox-open')).toHaveTextContent(
      'بوابة HRSD · G1 اعتماد الإدارة',
    );
    expect(row).not.toHaveTextContent('procedure_gate');
    expect(row).not.toHaveTextContent('Management approval');
    expect(within(row).getByTestId('inbox-subject-link')).toHaveAttribute(
      'href',
      '/projects/p-1/procedure',
    );
    unmount();
    wrap(<InboxView items={[gate]} nextCursor={null} filters={filters} resourceTypes={[]} />);
    expect(screen.getByTestId('inbox-open')).toHaveTextContent(
      'HRSD Portal · G1 Management approval',
    );
  });

  it('decides on behalf of the delegator for delegated items', async () => {
    vi.mocked(decideAction).mockResolvedValue({ ok: true, data: request() });
    wrap(
      <InboxView
        items={[inboxItem({ viaDelegationId: 'd1', approverMembershipId: 'm-boss' })]}
        nextCursor={null}
        filters={filters}
        resourceTypes={[]}
      />,
    );
    expect(screen.getByTestId('via-delegation')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('inbox-approve'));
    await userEvent.click(await screen.findByTestId('decision-submit'));
    await waitFor(() =>
      expect(decideAction).toHaveBeenCalledWith(
        'req-1',
        expect.objectContaining({ onBehalfOf: 'm-boss' }),
      ),
    );
  });

  it('marks overdue items and shows an empty state', () => {
    const { unmount } = wrap(
      <InboxView
        items={[
          inboxItem({
            step: {
              id: 's',
              index: 0,
              key: 'k',
              name: 'QA',
              dueAt: '2026-12-01T00:00:00.000Z',
              overdue: true,
            },
          }),
        ]}
        nextCursor={null}
        filters={filters}
        resourceTypes={[]}
      />,
    );
    expect(screen.getByText(/Overdue since/)).toBeInTheDocument();
    unmount();
    wrap(<InboxView items={[]} nextCursor={null} filters={filters} resourceTypes={[]} />);
    expect(screen.getByText('Nothing waiting for you')).toBeInTheDocument();
  });

  it('filters through the URL', async () => {
    wrap(<InboxView items={[]} nextCursor={null} filters={filters} resourceTypes={[]} />);
    await userEvent.click(screen.getByTestId('filter-overdue'));
    expect(replace).toHaveBeenCalledWith('/approvals/inbox?overdue=true');
  });
});

describe('RequestDetail', () => {
  const previous = request({
    id: 'req-1',
    resourceRevision: 1,
    status: 'changes_requested',
    data: { amount: 1200, vendor: 'Acme', note: 'rush' },
  });

  it('shows step progress, the revision diff and the decision panel for an assigned approver', () => {
    wrap(<RequestDetail request={request()} previous={previous} templates={[]} canSubmit />);
    const steps = screen.getAllByTestId('step');
    expect(steps).toHaveLength(2);
    expect(steps[0]).toHaveAttribute('data-status', 'active');
    expect(steps[1]).toHaveTextContent('2 of 3 approvers must approve.');
    const rows = screen.getAllByTestId('diff-row');
    expect(rows.map((r) => r.getAttribute('data-kind')).sort()).toEqual(['changed', 'removed']);
    expect(screen.getByTestId('diff')).toHaveTextContent('1200');
    expect(screen.getByTestId('diff')).toHaveTextContent('900');
    expect(screen.getByTestId('decision-panel')).toBeInTheDocument();
    expect(screen.getByTestId('revisions')).toHaveTextContent('Revision 1');
  });

  it('shows the first submission data when there is no earlier revision', () => {
    wrap(
      <RequestDetail
        request={request({ revisions: [], supersedesRequestId: null })}
        previous={null}
        templates={[]}
        canSubmit
      />,
    );
    expect(screen.getByTestId('submitted-data')).toHaveTextContent('Acme');
    expect(screen.queryByTestId('diff')).toBeNull();
  });

  it('hides the decision form when the caller is not an approver and says why', () => {
    wrap(
      <RequestDetail
        request={request({
          my: {
            canDecide: false,
            approverMembershipId: null,
            viaDelegationId: null,
            canCancel: false,
          },
        })}
        previous={null}
        templates={[]}
        canSubmit
      />,
    );
    expect(screen.queryByTestId('decide-form')).toBeNull();
    expect(screen.getByTestId('no-decision-reason')).toHaveTextContent(/not an approver/);
  });

  it('shows decision history with reasons and the closing feedback, and offers resubmit', async () => {
    const changed = request({
      id: 'req-1',
      resourceRevision: 1,
      status: 'changes_requested',
      finalReason: 'Total does not match the quote',
      closedBy: me,
      closedAt: '2026-12-09T12:00:00.000Z',
      my: { canDecide: false, approverMembershipId: null, viaDelegationId: null, canCancel: false },
      decisions: [
        {
          id: 'd1',
          stepId: 'step-1',
          stepIndex: 0,
          approver: me,
          actor: me,
          delegationId: null,
          decision: 'request_changes',
          reason: 'Total does not match the quote',
          resourceRevision: 1,
          requestVersion: 1,
          ruleResult: null,
          createdAt: '2026-12-09T12:00:00.000Z',
        },
      ],
    });
    wrap(
      <RequestDetail
        request={changed}
        previous={null}
        templates={[
          {
            id: 't1',
            key: 'purchase',
            name: 'Purchase',
            resourceType: 'purchase',
            latestVersion: 1,
            archivedAt: null,
            createdByMembershipId: null,
            createdAt: '',
            updatedAt: '',
            latest: {
              id: 'v',
              version: 1,
              definition: {} as TemplateDefinition,
              createdByMembershipId: null,
              createdAt: '',
            },
          },
        ]}
        canSubmit
      />,
    );
    expect(screen.getByTestId('feedback')).toHaveTextContent('Total does not match the quote');
    expect(screen.getByTestId('history-item')).toHaveAttribute('data-decision', 'request_changes');
    vi.mocked(submitRequestAction).mockResolvedValue({ ok: true, data: request({ id: 'req-9' }) });
    await userEvent.click(screen.getByTestId('resubmit'));
    const dialog = await screen.findByRole('dialog');
    // The revision to resubmit is suggested as the next one.
    expect(within(dialog).getByTestId('submit-revision')).toHaveValue(2);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resubmit' }));
    await waitFor(() =>
      expect(submitRequestAction).toHaveBeenCalledWith(
        expect.objectContaining({
          templateKey: 'purchase',
          resourceId: 'aaaaaaaa-1111-4111-8111-111111111111',
          resourceRevision: 2,
        }),
      ),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith('/approvals/requests/req-9'));
  });

  it('points a superseded request to the latest one', () => {
    wrap(
      <RequestDetail
        request={request({ id: 'req-1', status: 'superseded' })}
        previous={null}
        templates={[]}
        canSubmit
      />,
    );
    expect(screen.getByTestId('superseded-banner')).toBeInTheDocument();
    expect(screen.getByTestId('no-decision-reason')).toHaveTextContent(/closed/);
  });
});

describe('TemplateEditor', () => {
  const members = [
    { value: '11111111-1111-4111-8111-111111111111', label: 'Owner A' },
    { value: '22222222-2222-4222-8222-222222222222', label: 'Member A' },
  ];
  const roles = [{ value: 'executive', label: 'Executive' }];

  const detail = (): ApprovalTemplateDetail => {
    const definition: TemplateDefinition = {
      steps: [
        {
          key: 'qa',
          name: 'QA review',
          approvers: [{ type: 'person', membershipId: members[1]!.value }],
          rule: { mode: 'all' },
        },
      ],
      exceptionOwner: { type: 'person', membershipId: members[0]!.value },
      separationOfDuties: true,
    };
    const v = (version: number) => ({
      id: `v${version}`,
      version,
      definition,
      createdByMembershipId: null,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    return {
      id: 't1',
      key: 'purchase',
      name: 'Purchase',
      resourceType: 'purchase',
      latestVersion: 2,
      archivedAt: null,
      createdByMembershipId: null,
      createdAt: '',
      updatedAt: '',
      latest: v(2),
      versions: [v(1), v(2)],
    };
  };

  it('blocks publishing an incomplete template and lists the problems', async () => {
    wrap(<TemplateEditor template={null} members={members} roles={roles} />);
    await userEvent.click(screen.getByTestId('publish-template'));
    expect(await screen.findByTestId('editor-errors')).toBeInTheDocument();
    expect(screen.getByText('Give the step a name.')).toBeInTheDocument();
    expect(screen.getByText('Choose the exception owner.')).toBeInTheDocument();
    expect(createTemplateAction).not.toHaveBeenCalled();
  });

  it('builds a sequential + parallel quorum + conditional template and creates it', async () => {
    vi.mocked(createTemplateAction).mockResolvedValue({
      ok: true,
      data: { ...detail(), id: 'new-id' },
    });
    wrap(<TemplateEditor template={null} members={members} roles={roles} />);
    fireEvent.change(screen.getByTestId('template-name'), {
      target: { value: 'Purchase approval' },
    });
    fireEvent.change(screen.getByTestId('template-key'), { target: { value: 'purchase' } });
    fireEvent.change(screen.getByTestId('template-resource-type'), {
      target: { value: 'purchase' },
    });

    // Step 1: a single approver.
    fireEvent.change(screen.getByTestId('step-0-name'), { target: { value: 'QA review' } });
    await pickValue(screen.getByTestId('step-0-approver-0-value'), members[1]!.value);

    // Step 2: parallel quorum 2-of-3 that only applies above a threshold.
    await userEvent.click(screen.getByTestId('add-step'));
    fireEvent.change(screen.getByTestId('step-1-name'), { target: { value: 'Budget' } });
    await pickValue(screen.getByTestId('step-1-approver-0-value'), members[0]!.value);
    await userEvent.click(screen.getByTestId('step-1-add-approver'));
    await pickValue(screen.getByTestId('step-1-approver-1-value'), members[1]!.value);
    await userEvent.click(screen.getByTestId('step-1-add-approver'));
    await pickValue(screen.getByTestId('step-1-approver-2-type'), 'role');
    await pickValue(screen.getByTestId('step-1-approver-2-value'), 'executive');
    await pickValue(screen.getByTestId('step-1-rule'), 'quorum');
    fireEvent.change(screen.getByTestId('step-1-quorum'), { target: { value: '2' } });
    await pickValue(screen.getByTestId('step-1-condition-mode'), 'leaf');
    fireEvent.change(screen.getByTestId('step-1-condition-value'), { target: { value: '10000' } });
    fireEvent.change(screen.getByTestId('step-1-due'), { target: { value: '48' } });

    await pickValue(screen.getByTestId('exception-owner-value'), members[0]!.value);
    await userEvent.click(screen.getByTestId('publish-template'));
    await waitFor(() => expect(createTemplateAction).toHaveBeenCalled());
    expect(createTemplateAction).toHaveBeenCalledWith({
      key: 'purchase',
      name: 'Purchase approval',
      resourceType: 'purchase',
      definition: {
        steps: [
          {
            key: 'step-1',
            name: 'QA review',
            approvers: [{ type: 'person', membershipId: members[1]!.value }],
            rule: { mode: 'all' },
          },
          {
            key: 'step-2',
            name: 'Budget',
            approvers: [
              { type: 'person', membershipId: members[0]!.value },
              { type: 'person', membershipId: members[1]!.value },
              { type: 'role', roleKey: 'executive' },
            ],
            rule: { mode: 'quorum', required: 2 },
            condition: { field: 'amount', op: 'gte', value: 10000 },
            dueInHours: 48,
          },
        ],
        exceptionOwner: { type: 'person', membershipId: members[0]!.value },
        separationOfDuties: true,
      },
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith('/approvals/templates/new-id'));
  });

  it('publishing an edit creates the next version with the optimistic check', async () => {
    vi.mocked(publishTemplateVersionAction).mockResolvedValue({
      ok: true,
      data: { ...detail(), latestVersion: 3 },
    });
    wrap(<TemplateEditor template={detail()} members={members} roles={roles} />);
    expect(screen.getByTestId('publish-note')).toHaveTextContent('creates version 3');
    expect(screen.getByTestId('publish-template')).toBeDisabled(); // nothing changed yet
    await userEvent.clear(screen.getByTestId('step-0-name'));
    await userEvent.type(screen.getByTestId('step-0-name'), 'QA and legal');
    expect(screen.getByTestId('publish-template')).toHaveTextContent('Publish version 3');
    await userEvent.click(screen.getByTestId('publish-template'));
    await waitFor(() => expect(publishTemplateVersionAction).toHaveBeenCalled());
    const [id, body] = vi.mocked(publishTemplateVersionAction).mock.calls[0]!;
    expect(id).toBe('t1');
    expect(body.expectedLatestVersion).toBe(2);
    expect(body.definition.steps[0]!.name).toBe('QA and legal');
    expect(body.definition.steps[0]!.key).toBe('qa'); // keys of existing steps are stable
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('shows the server problems when the engine rejects the definition', async () => {
    vi.mocked(publishTemplateVersionAction).mockResolvedValue({
      ok: false,
      error: {
        status: 422,
        code: 'INVALID_TEMPLATE',
        message: 'x',
        details: { problems: ['steps[0]: quorum 5 exceeds the 2 named approvers'] },
      },
    });
    wrap(<TemplateEditor template={detail()} members={members} roles={roles} />);
    await userEvent.type(screen.getByTestId('step-0-name'), '!');
    await userEvent.click(screen.getByTestId('publish-template'));
    const box = await screen.findByTestId('editor-server-error');
    expect(box).toHaveTextContent('The template is not valid');
    expect(box).toHaveTextContent('quorum 5 exceeds');
  });

  it('lists versions and loads an older one as a draft without publishing', async () => {
    wrap(<TemplateEditor template={detail()} members={members} roles={roles} />);
    const items = screen.getAllByTestId('version-item');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('v2');
    expect(items[0]).toHaveTextContent('Current');
    await userEvent.click(within(items[1]!).getByRole('button', { name: 'Restore as draft' }));
    expect(publishTemplateVersionAction).not.toHaveBeenCalled();
  });

  it('moves and removes steps with the keyboard-reachable buttons', async () => {
    wrap(<TemplateEditor template={detail()} members={members} roles={roles} />);
    await userEvent.click(screen.getByTestId('add-step'));
    await userEvent.type(screen.getByTestId('step-1-name'), 'Second');
    await userEvent.click(screen.getByRole('button', { name: 'Move step 2 up' }));
    expect(screen.getByTestId('step-toggle-0')).toHaveTextContent('Second');
    await userEvent.click(screen.getByRole('button', { name: 'Remove step 1' }));
    expect(screen.getAllByTestId('step-editor')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Remove step 1' })).toBeDisabled();
  });
});

describe('DelegationsView', () => {
  const members = [
    { value: 'm1', label: 'Owner A' },
    { value: 'm2', label: 'Member A' },
  ];
  const delegation = (over: Partial<Delegation> = {}): Delegation => ({
    id: 'd1',
    delegatorMembershipId: 'm1',
    delegateMembershipId: 'm2',
    startsAt: '2026-12-01T00:00:00.000Z',
    endsAt: '2026-12-31T00:00:00.000Z',
    resourceTypes: ['purchase'],
    reason: 'On leave',
    createdByMembershipId: 'm1',
    revokedAt: null,
    revokedByMembershipId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    active: true,
    ...over,
  });
  const props = {
    members,
    canCreate: true,
    canManage: false,
    scope: 'mine' as const,
    activeOnly: false,
  };

  it('lists delegations with names and status, and revokes after confirmation', async () => {
    vi.mocked(revokeDelegationAction).mockResolvedValue({
      ok: true,
      data: delegation({ revokedAt: 'x', active: false }),
    });
    wrap(<DelegationsView items={[delegation()]} {...props} />);
    const row = screen.getByTestId('delegation-row');
    expect(row).toHaveTextContent('Owner A');
    expect(row).toHaveTextContent('Member A');
    expect(row).toHaveTextContent('Active');
    await userEvent.click(screen.getByTestId('revoke-delegation'));
    const confirmDialog = await screen.findByRole('dialog');
    await userEvent.click(within(confirmDialog).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(revokeDelegationAction).toHaveBeenCalledWith('d1'));
  });

  it('validates and creates a delegation', async () => {
    vi.mocked(createDelegationAction).mockResolvedValue({ ok: true, data: delegation() });
    wrap(<DelegationsView items={[]} {...props} />);
    await userEvent.click(screen.getByTestId('new-delegation'));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create delegation' }));
    expect(createDelegationAction).not.toHaveBeenCalled();
    expect(await within(dialog).findByText('Choose who will act for you.')).toBeInTheDocument();
    await pickValue(within(dialog).getByTestId('delegation-delegate'), 'm2');
    const future = new Date(Date.now() + 5 * 86_400_000);
    const local = new Date(future.getTime() - future.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);
    await pickDateTime(within(dialog).getByTestId('delegation-ends'), local);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create delegation' }));
    await waitFor(() => expect(createDelegationAction).toHaveBeenCalled());
    expect(vi.mocked(createDelegationAction).mock.calls[0]![0]).toMatchObject({
      delegateMembershipId: 'm2',
    });
  });

  it('shows the API reason when the delegation window is refused', async () => {
    vi.mocked(createDelegationAction).mockResolvedValue({
      ok: false,
      error: { status: 422, code: 'DELEGATION_WINDOW', message: 'x' },
    });
    wrap(<DelegationsView items={[]} {...props} />);
    await userEvent.click(screen.getByTestId('new-delegation'));
    const dialog = await screen.findByRole('dialog');
    await pickValue(within(dialog).getByTestId('delegation-delegate'), 'm2');
    const future = new Date(Date.now() + 5 * 86_400_000);
    const local = new Date(future.getTime() - future.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);
    await pickDateTime(within(dialog).getByTestId('delegation-ends'), local);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create delegation' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /delegation period is not valid/,
    );
  });

  it('hides creation without the permission', () => {
    wrap(<DelegationsView items={[]} {...props} canCreate={false} />);
    expect(screen.queryByTestId('new-delegation')).toBeNull();
    expect(screen.queryByTestId('toggle-scope')).toBeNull();
  });
});

describe('LiveRefresh', () => {
  const captured = () => {
    let listener: ((n: { category: string; link: string | null }) => void) | undefined;
    onCreated.mockImplementation((l) => {
      listener = l;
      return () => undefined;
    });
    return () => listener!;
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes once, after a pause, for an approval notification, and ignores others', () => {
    const listener = captured();
    wrap(<LiveRefresh />);
    listener()({ category: 'mention', link: '/projects/1' });
    act(() => void vi.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS * 2));
    expect(refresh).not.toHaveBeenCalled();
    listener()({ category: 'approval', link: '/approvals/requests/1' });
    expect(refresh).not.toHaveBeenCalled(); // debounced, not immediate
    act(() => void vi.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS));
    expect(refresh).toHaveBeenCalledTimes(1);
    listener()({ category: 'system', link: '/approvals/inbox' });
    act(() => void vi.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('coalesces a burst of notifications into one refresh', () => {
    const listener = captured();
    wrap(<LiveRefresh />);
    for (let i = 0; i < 25; i++) {
      listener()({ category: 'approval', link: `/approvals/requests/${i}` });
      act(() => void vi.advanceTimersByTime(20));
    }
    act(() => void vi.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('holds the refresh while the tab is hidden and runs it when the tab is shown', () => {
    const listener = captured();
    let state: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    wrap(<LiveRefresh />);
    listener()({ category: 'approval', link: '/approvals/requests/1' });
    act(() => void vi.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS * 4));
    expect(refresh).not.toHaveBeenCalled();
    state = 'visible';
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('Arabic', () => {
  it('renders the inbox and the request detail in Arabic with no missing messages', () => {
    const { unmount } = wrap(
      <InboxView
        items={[inboxItem()]}
        nextCursor={null}
        filters={{ overdue: false, resourceType: '', cursor: '' }}
        resourceTypes={[]}
      />,
      'ar',
    );
    expect(screen.getByTestId('inbox-approve')).toHaveTextContent('موافقة');
    unmount();
    wrap(
      <RequestDetail
        request={request()}
        previous={request({ id: 'req-1', resourceRevision: 1, data: { amount: 1 } })}
        templates={[]}
        canSubmit
      />,
      'ar',
    );
    expect(screen.getByTestId('request-status')).toHaveTextContent('قيد الانتظار');
    expect(screen.getByTestId('decision-panel')).toBeInTheDocument();
  });

  it('renders the builder and delegations in Arabic', () => {
    const { unmount } = wrap(<TemplateEditor template={null} members={[]} roles={[]} />, 'ar');
    expect(screen.getByTestId('publish-template')).toHaveTextContent('إنشاء القالب');
    unmount();
    wrap(
      <DelegationsView
        items={[]}
        members={[]}
        canCreate
        canManage
        scope="mine"
        activeOnly={false}
      />,
      'ar',
    );
    expect(screen.getByTestId('new-delegation')).toHaveTextContent('تفويض جديد');
  });
});
