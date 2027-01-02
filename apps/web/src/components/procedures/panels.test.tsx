// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import en from '../../../messages/en.json';
import type { ProcedureStage } from '../../lib/api/procedures';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../files/actions', () => ({
  createUploadAction: vi.fn(),
  completeUploadAction: vi.fn(),
  getFileAction: vi.fn(),
  downloadLinkAction: vi.fn(),
  listFilesAction: vi.fn(async () => ({
    ok: true,
    data: [{ id: 'f1', fileName: 'plan.pdf', status: 'clean' }],
  })),
}));
vi.mock('../../app/(shell)/knowledge/actions', () => ({
  listDocumentTitlesAction: vi.fn(async () => ({ ok: true, data: [{ id: 'd1', title: 'Brief' }] })),
}));
vi.mock('../../app/(shell)/projects/[id]/procedure/actions', () => ({
  decideGateAction: vi.fn(),
  linkOutputAction: vi.fn(),
  reopenStageAction: vi.fn(),
  requestTailoringAction: vi.fn(),
  setCriterionAction: vi.fn(),
  stageCommandAction: vi.fn(),
  unlinkOutputAction: vi.fn(),
}));

import {
  decideGateAction,
  linkOutputAction,
} from '../../app/(shell)/projects/[id]/procedure/actions';
import { GateDrawer } from './gate-drawer';
import { StageDrawer } from './stage-drawer';

const stage = (over: Partial<ProcedureStage> = {}): ProcedureStage => ({
  id: 's2',
  code: 'S2',
  kind: 'stage',
  phaseId: 'p1',
  name: 'Solution definition',
  nameAr: 'تعريف الحل',
  position: 2,
  weight: 6,
  ownerRole: 'project_owner',
  assigneeMembershipId: null,
  status: 'open',
  approvalMode: null,
  approvalRequestId: null,
  mergedIntoCode: null,
  reopenReason: null,
  rejectionReason: null,
  startedAt: null,
  completedAt: null,
  completedByMembershipId: null,
  missing: ['criterion:published', 'output:plan'],
  blockedBy: null,
  canAct: true,
  canDecide: false,
  waitingForOther: false,
  noApprover: false,
  canOpenApproval: false,
  criteria: [{ key: 'published', text: 'Plan is published', textAr: '', checked: false }],
  outputs: [
    {
      key: 'plan',
      name: 'Build plan',
      nameAr: '',
      required: true,
      linkKind: null,
      url: null,
      knowledgeDocumentId: null,
      fileId: null,
      linkTitle: null,
    },
    {
      key: 'sitemap',
      name: 'Sitemap',
      nameAr: '',
      required: false,
      linkKind: 'file',
      url: null,
      knowledgeDocumentId: null,
      fileId: 'f9',
      linkTitle: 'sitemap.pdf',
    },
  ],
  ...over,
});
const gate = (over: Partial<ProcedureStage> = {}) =>
  stage({
    id: 'g1',
    code: 'G1',
    kind: 'gate',
    name: 'Management approval',
    status: 'pending',
    ownerRole: 'management',
    approvalRequestId: 'r1',
    canAct: false,
    canDecide: true,
    missing: [],
    criteria: [],
    outputs: [],
    ...over,
  });

const run = vi.fn(async (fn: () => Promise<unknown>) => {
  await fn();
  return true;
});
beforeEach(() => vi.clearAllMocks());

const wrap = (ui: React.ReactNode) => {
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <ToastProvider>{ui}</ToastProvider>
    </NextIntlClientProvider>,
  );
  return userEvent.setup();
};
const openStage = (s: ProcedureStage) =>
  wrap(
    <StageDrawer
      stage={s}
      projectId="p"
      owner="Noor"
      people={{ m1: 'Noor' }}
      canWork
      canManage
      roleLabel="Project owner"
      busy={false}
      locale="en"
      run={run}
      onClose={() => {}}
    />,
  );
const openGate = (g: ProcedureStage) =>
  wrap(
    <GateDrawer
      gate={g}
      stages={[stage({ status: 'done' }), g]}
      projectId="p"
      approver="Management"
      people={{ m1: 'Noor' }}
      locale="en"
      busy={false}
      stageHref={(c) => `?stage=${c}`}
      run={run}
      onClose={() => {}}
    />,
  );

describe('StageDrawer', () => {
  it('counts what is left once, and names linked files', () => {
    openStage(stage());
    expect(screen.getByTestId('stage-missing')).toHaveTextContent('2 requirements left');
    expect(screen.getByTestId('stage-complete')).toBeDisabled();
    expect(screen.getByText('sitemap.pdf')).toBeInTheDocument();
  });

  it('links an output to a knowledge page picked by its title', async () => {
    const user = openStage(stage());
    await user.click(screen.getByTestId('link-plan'));
    await user.click(screen.getByRole('button', { name: 'Knowledge page' }));
    await user.click(screen.getByTestId('link-save'));
    expect(screen.getByTestId('link-error')).toBeInTheDocument();
    await user.click(screen.getByTestId('link-page'));
    await user.click(await screen.findByRole('option', { name: 'Brief' }));
    await user.click(screen.getByTestId('link-save'));
    expect(linkOutputAction).toHaveBeenCalledWith('p', 'S2', 'plan', {
      linkKind: 'knowledge',
      knowledgePageId: 'd1',
    });
  });

  it('is ready when nothing is missing', () => {
    openStage(stage({ missing: [] }));
    expect(screen.getByTestId('stage-ready')).toBeInTheDocument();
    expect(screen.getByTestId('stage-complete')).toBeEnabled();
  });
});

describe('GateDrawer', () => {
  it('approves the gate', async () => {
    const user = openGate(gate());
    expect(within(screen.getByTestId('gate-drawer')).getByText(/S2/)).toBeInTheDocument();
    await user.click(screen.getByTestId('gate-approve'));
    expect(decideGateAction).toHaveBeenCalledWith('p', 'G1', { decision: 'approve' });
  });

  it('sends it back only with a reason', async () => {
    const user = openGate(gate());
    await user.click(screen.getByTestId('gate-return'));
    expect(screen.getByTestId('gate-return-confirm')).toBeDisabled();
    await user.type(screen.getByTestId('gate-reason'), 'Scope is missing');
    await user.click(screen.getByTestId('gate-return-confirm'));
    await waitFor(() =>
      expect(decideGateAction).toHaveBeenCalledWith('p', 'G1', {
        decision: 'send_back',
        reason: 'Scope is missing',
      }),
    );
  });

  it('offers no decision to others', () => {
    openGate(gate({ canDecide: false }));
    expect(screen.queryByTestId('gate-approve')).toBeNull();
    expect(screen.queryByTestId('gate-link-G1')).toBeNull();
  });

  it('tells whoever did the work that somebody else decides, and when nobody is asked', () => {
    openGate(gate({ canDecide: false, waitingForOther: true, noApprover: true }));
    expect(
      screen.getByText('You completed work in this phase, so someone else must approve it.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('gate-no-approver')).toBeInTheDocument();
    expect(screen.queryByTestId('gate-approve')).toBeNull();
  });
});
