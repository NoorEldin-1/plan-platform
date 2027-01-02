// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { AiPolicyState, AiUsageSummary } from '../../lib/api/admin';
import type { AiAnswer, AiProposal } from '../../lib/api/ai';

vi.mock('../../app/(shell)/ai/actions', () => ({
  askAction: vi.fn(),
  applyProposalAction: vi.fn(),
  rejectProposalAction: vi.fn(),
  listTasksAction: vi.fn(),
}));

import {
  applyProposalAction,
  askAction,
  listTasksAction,
  rejectProposalAction,
} from '../../app/(shell)/ai/actions';
import { AiWorkspace } from './ai-workspace';

const wrap = (ui: ReactNode, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'en' ? en : ar}
      onError={(e) => {
        throw e;
      }}
    >
      {ui}
    </NextIntlClientProvider>,
  );

const PROJECT = '0f8fad5b-d9cb-469f-a165-70867728950e';
const TASK = '1f8fad5b-d9cb-469f-a165-70867728950e';
const projects = [{ id: PROJECT, label: 'WEB · Website' }];

const proposal = (over: Partial<AiProposal> = {}): AiProposal => ({
  id: '2f8fad5b-d9cb-469f-a165-70867728950e',
  capability: 'decomposition',
  action: 'tasks.create',
  targetType: 'task',
  targetId: TASK,
  payload: {
    projectId: PROJECT,
    parentId: TASK,
    tasks: [
      { title: 'Filter state in the URL', description: 'Keep it shareable' },
      { title: 'Facet components', description: '' },
    ],
  },
  payloadHash: 'a'.repeat(64),
  status: 'pending',
  expiresAt: '2026-12-14T12:30:00.000Z',
  createdAt: '2026-12-14T12:00:00.000Z',
  decidedAt: null,
  result: null,
  ...over,
});

const answer = (over: Partial<AiAnswer> = {}): AiAnswer => ({
  capability: 'knowledge',
  answer: 'Approvals are bound to a revision.',
  proposal: null,
  citations: [],
  report: null,
  rejectedToolCalls: [],
  provider: 'mock',
  model: 'plan-mock-1',
  correlationId: 'corr-123',
  redactions: 2,
  ...over,
});

const policyState: AiPolicyState = {
  policy: {
    allowedProviders: [],
    allowedModels: ['plan-mock-1'],
    externalProvidersAllowed: false,
    defaultProvider: null,
    defaultModel: null,
    monthlyTokenBudget: 1000,
    monthlyCostBudgetMicros: null,
    retentionDays: 30,
    redaction: { emails: true, phones: true, tokens: false, customPatterns: [] },
  },
  version: 1,
  updatedAt: null,
  providers: [],
};
const usage: AiUsageSummary = {
  period: { start: '2026-12-01', end: '2027-01-01' },
  tokensUsed: 850,
  costMicrosUsed: 5_000_000,
  monthlyTokenBudget: 1000,
  monthlyCostBudgetMicros: 20_000_000,
};

const base = {
  projects,
  brands: [],
  canReport: true,
  permissions: ['ai.use', 'task.create', 'knowledge.read'],
  userName: 'Nour',
  pending: [] as AiProposal[],
  policy: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listTasksAction).mockResolvedValue({
    ok: true,
    data: [{ id: TASK, label: 'WEB-1 · Filters' }],
  });
});
afterEach(cleanup);

async function ask(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.type(screen.getByLabelText('Message', { exact: true }), text);
  await user.click(screen.getByRole('button', { name: 'Send' }));
}

describe('AiWorkspace', () => {
  it('starts with the help message, the capability chips and a read-only settings card', () => {
    wrap(<AiWorkspace {...base} />);
    expect(screen.getByRole('log', { name: 'Conversation' })).toHaveTextContent(
      /I can plan projects/,
    );
    const chips = within(screen.getByRole('group', { name: 'Capabilities' })).getAllByRole(
      'button',
    );
    // No brand: no content drafts. Report queries need report.read (granted here).
    expect(chips.map((c) => c.textContent)).toEqual([
      'Plan a project',
      'Decompose a task',
      'Identify risks',
      'Summarize a meeting',
      'Workload suggestions',
      'Report query',
      'Knowledge search',
    ]);
    expect(screen.getByRole('button', { name: 'Knowledge search' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('ai-settings')).toHaveTextContent(/Only owners and administrators/);
    expect(screen.getByTestId('ai-state')).toHaveTextContent('Available');
  });

  it('shows the answer with its sources and the audit line', async () => {
    vi.mocked(askAction).mockResolvedValue({
      ok: true,
      data: answer({
        citations: [
          {
            sourceType: 'knowledge_document',
            sourceId: 'k1',
            title: 'How we run approvals',
            snippet: 'x',
          },
        ],
      }),
    });
    const user = userEvent.setup();
    wrap(<AiWorkspace {...base} />);
    await ask(user, 'What is the approval policy?');
    expect(await screen.findByTestId('ai-answer')).toHaveTextContent(
      'Approvals are bound to a revision.',
    );
    expect(askAction).toHaveBeenCalledWith({
      capability: 'knowledge',
      prompt: 'What is the approval policy?',
    });
    expect(screen.getByRole('link', { name: 'How we run approvals' })).toHaveAttribute(
      'href',
      '/knowledge/k1',
    );
    expect(screen.queryByText(/excluded/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('ai-audit')).toHaveTextContent(
      'Audit · correlation corr-123 · plan-mock-1 · redacted fields: 2',
    );
  });

  it('unavailable: a banner, the badge, a disabled composer, and a way back', async () => {
    vi.mocked(askAction).mockResolvedValue({
      ok: false,
      error: { status: 503, code: 'AI_UNAVAILABLE', message: 'down' },
    });
    const user = userEvent.setup();
    wrap(<AiWorkspace {...base} />);
    await ask(user, 'Anything');
    expect(await screen.findByTestId('ai-unavailable')).toHaveTextContent(
      'AI suggestions are unavailable right now',
    );
    expect(screen.getByTestId('ai-state')).toHaveTextContent('Unavailable');
    expect(screen.getByLabelText('Message', { exact: true })).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Continue without AI' })).toHaveAttribute(
      'href',
      '/projects',
    );
    expect(screen.getByRole('link', { name: 'Keyword search' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByLabelText('Message', { exact: true })).toBeEnabled();
    expect(screen.queryByTestId('ai-unavailable')).toBeNull();
  });

  it('other failures are an error message in the conversation, not the unavailable state', async () => {
    vi.mocked(askAction).mockResolvedValue({
      ok: false,
      error: { status: 502, code: 'AI_OUTPUT_INVALID', message: 'bad' },
    });
    const user = userEvent.setup();
    wrap(<AiWorkspace {...base} />);
    await ask(user, 'Anything');
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be used/);
    expect(screen.queryByTestId('ai-unavailable')).toBeNull();
  });

  it('decomposition needs a project and a task, then proposes; applying sends the exact reviewed payload', async () => {
    const p = proposal();
    vi.mocked(askAction).mockResolvedValue({
      ok: true,
      data: answer({ capability: 'decomposition', answer: null, proposal: p }),
    });
    vi.mocked(applyProposalAction).mockResolvedValue({
      ok: true,
      data: {
        ...p,
        status: 'applied',
        decidedAt: '2026-12-14T12:05:00.000Z',
        result: {
          created: [
            { type: 'task', id: 'a' },
            { type: 'task', id: 'b' },
          ],
        },
      },
    });
    const user = userEvent.setup();
    wrap(<AiWorkspace {...base} />);
    await user.click(screen.getByRole('button', { name: 'Decompose a task' }));
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.click(screen.getByRole('combobox', { name: /^Project/ }));
    await user.click(screen.getByRole('option', { name: 'WEB · Website' }));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: /^Task to break down/ })).toHaveTextContent(
        'WEB-1 · Filters',
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(askAction).toHaveBeenCalledWith({
      capability: 'decomposition',
      projectId: PROJECT,
      taskId: TASK,
    });

    const card = await screen.findByTestId('ai-proposal');
    expect(card).toHaveTextContent('Not executed');
    expect(card).toHaveTextContent('Filter state in the URL');
    expect(applyProposalAction).not.toHaveBeenCalled(); // nothing happens before the confirmation
    await user.click(within(card).getByRole('button', { name: 'Review & apply' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review & apply' });
    expect(dialog).toHaveTextContent('task.create');
    expect(dialog).toHaveTextContent('Creates 2 subtasks under WEB-1 · Filters');
    await user.click(within(dialog).getByRole('button', { name: 'Apply exactly this' }));
    expect(applyProposalAction).toHaveBeenCalledWith({
      id: p.id,
      payload: p.payload,
      payloadHash: p.payloadHash,
    });
    expect(await screen.findByTestId('ai-applied')).toHaveTextContent(/Applied by Nour/);
    expect(screen.getByTestId('ai-applied')).toHaveTextContent('2 items were created');
    expect(within(card).queryByRole('button', { name: 'Review & apply' })).toBeNull();
  });

  it('a partly applied proposal shows the ids of the records that were created', async () => {
    const p = proposal();
    vi.mocked(applyProposalAction).mockResolvedValue({
      ok: false,
      error: {
        status: 409,
        code: 'AI_PROPOSAL_PARTIALLY_APPLIED',
        message: 'partial',
        details: { created: [{ type: 'task', id: 'task-id-1' }], error: 'FORBIDDEN' },
      },
    });
    const user = userEvent.setup();
    wrap(<AiWorkspace {...base} pending={[p]} />);
    const card = screen.getByTestId('ai-proposal');
    await user.click(within(card).getByRole('button', { name: 'Review & apply' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review & apply' });
    await user.click(within(dialog).getByRole('button', { name: 'Apply exactly this' }));
    const partial = await screen.findByTestId('ai-partial');
    expect(partial).toHaveTextContent('Only part of the proposal could be applied.');
    expect(partial).toHaveTextContent('1 record was created before it stopped');
    expect(partial).toHaveTextContent('task-id-1');
    expect(within(card).queryByRole('button', { name: 'Review & apply' })).toBeNull();
  });

  it('dismissing rejects the proposal and nothing is applied', async () => {
    const p = proposal();
    vi.mocked(rejectProposalAction).mockResolvedValue({
      ok: true,
      data: { ...p, status: 'rejected' },
    });
    const user = userEvent.setup();
    wrap(<AiWorkspace {...base} pending={[p]} />);
    const card = screen.getByTestId('ai-proposal');
    await user.click(within(card).getByRole('button', { name: 'Dismiss' }));
    expect(rejectProposalAction).toHaveBeenCalledWith(p.id);
    expect(await within(card).findByText('Dismissed. Nothing was changed.')).toBeInTheDocument();
    expect(applyProposalAction).not.toHaveBeenCalled();
  });

  it('a proposal from before the reload is shown, and Review is disabled without the permission', () => {
    wrap(<AiWorkspace {...base} permissions={['ai.use']} pending={[proposal()]} />);
    expect(screen.getByRole('log')).toHaveTextContent(/still waiting for your decision/);
    const card = screen.getByTestId('ai-proposal');
    expect(within(card).getByRole('button', { name: 'Review & apply' })).toBeDisabled();
    expect(card).toHaveTextContent('AI cannot exceed your permissions: you lack task.create.');
  });

  it('shows the policy summary and the budget for people who manage it', () => {
    wrap(<AiWorkspace {...base} policy={{ state: policyState, usage }} />);
    const card = screen.getByTestId('ai-settings');
    expect(card).toHaveTextContent('plan-mock-1');
    expect(card).toHaveTextContent('E-mail addresses, Phone numbers');
    expect(card).toHaveTextContent('30 days');
    expect(card).toHaveTextContent('85%');
    expect(within(card).getByRole('progressbar', { name: 'Budget used' })).toHaveAttribute(
      'aria-valuenow',
      '85',
    );
    expect(screen.getByTestId('ai-cost-budget')).toHaveTextContent('$5.00 / $20.00');
    expect(screen.getByTestId('ai-manage-link')).toHaveAttribute('href', '/admin/settings');
  });

  it('renders in Arabic with the same structure', () => {
    wrap(<AiWorkspace {...base} />, 'ar');
    expect(screen.getByRole('log', { name: 'المحادثة' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'قسّم مهمة' })).toBeInTheDocument();
    expect(screen.getByTestId('ai-state')).toHaveTextContent('متاح');
  });
});
