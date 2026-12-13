'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Badge, Button } from '@plan/ui';
import {
  applyProposalAction,
  askAction,
  listTasksAction,
  rejectProposalAction,
} from '../../app/(shell)/ai/actions';
import {
  AI_UNAVAILABLE_CODES,
  type AiAnswer,
  type AiCapability,
  type AiCitation,
  type AiProposal,
  type PickOption,
} from '../../lib/api/ai';
import './ai.css';

type Problem = { kind: 'unavailable' | 'error'; code: string } | null;

const NEEDS_PROJECT: readonly AiCapability[] = ['planning', 'risks', 'workload'];
const OPTIONAL_PROJECT: readonly AiCapability[] = ['summary', 'report_query', 'knowledge'];
const NEEDS_PROMPT: readonly AiCapability[] = [
  'planning',
  'content_draft',
  'report_query',
  'knowledge',
];
const KNOWN_ERRORS = [
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_FAILED',
  'AI_OUTPUT_INVALID',
  'AI_PROPOSAL_TAMPERED',
  'AI_PROPOSAL_STALE',
  'AI_PROPOSAL_EXPIRED',
  'AI_PROPOSAL_NOT_PENDING',
  'AI_PROPOSAL_PARTIALLY_APPLIED',
  'FEATURE_DISABLED',
];

function citationHref(c: AiCitation): string {
  if (c.sourceType === 'knowledge_document') return `/knowledge/${c.sourceId}`;
  if (c.sourceType === 'task') return `/tasks/${c.sourceId}`;
  return `/projects/${c.sourceId}`;
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** The AI assistant workspace: capability + context picker, the answer, and the proposal review card. */
export function AiWorkspace({
  projects,
  brands,
  canReport,
}: {
  projects: PickOption[];
  brands: PickOption[];
  canReport: boolean;
}) {
  const t = useTranslations('ai');
  const ids = useId();
  const capabilities = (
    [
      'planning',
      'decomposition',
      'risks',
      'summary',
      'workload',
      'knowledge',
      ...(canReport ? (['report_query'] as const) : []),
      ...(brands.length > 0 ? (['content_draft'] as const) : []),
    ] as AiCapability[]
  ).filter(Boolean);

  const [capability, setCapability] = useState<AiCapability>('planning');
  const [projectId, setProjectId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [tasks, setTasks] = useState<PickOption[] | null>(null);
  const [brandId, setBrandId] = useState(brands[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<AiAnswer | null>(null);
  const [problem, setProblem] = useState<Problem>(null);

  useEffect(() => {
    if (capability !== 'decomposition' || !projectId) {
      setTasks(null);
      return;
    }
    let alive = true;
    void listTasksAction(projectId).then((res) => {
      if (!alive) return;
      setTasks(res.ok ? res.data : []);
      setTaskId(res.ok ? (res.data[0]?.id ?? '') : '');
    });
    return () => {
      alive = false;
    };
  }, [capability, projectId]);

  const fail = (code: string): Problem =>
    AI_UNAVAILABLE_CODES.includes(code) ? { kind: 'unavailable', code } : { kind: 'error', code };

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    setProblem(null);
    setAnswer(null);
    const res = await askAction({
      capability,
      prompt: String(fd.get('prompt') ?? ''),
      notes: String(fd.get('notes') ?? ''),
      ...(projectId ? { projectId } : {}),
      ...(capability === 'decomposition' && taskId ? { taskId } : {}),
      ...(capability === 'content_draft' && brandId ? { brandId } : {}),
    });
    setBusy(false);
    if (res.ok) setAnswer(res.data);
    else setProblem(fail(res.error.code));
  }

  const needsProject = NEEDS_PROJECT.includes(capability) || capability === 'decomposition';
  const showProject = needsProject || OPTIONAL_PROJECT.includes(capability);
  const canSubmit =
    !busy &&
    (!needsProject || projectId !== '') &&
    (capability !== 'decomposition' || taskId !== '') &&
    (capability !== 'content_draft' || brandId !== '');

  return (
    <div className="ai-layout">
      <form className="ai-form card" onSubmit={(e) => void onSubmit(e)} aria-busy={busy}>
        <h2 className="h3">{t('askHeading')}</h2>
        <div>
          <label className="label" htmlFor={`${ids}-cap`}>
            {t('fields.capability')}
          </label>
          <select
            id={`${ids}-cap`}
            className="input"
            value={capability}
            onChange={(e) => {
              setCapability(e.target.value as AiCapability);
              setAnswer(null);
              setProblem(null);
            }}
          >
            {capabilities.map((c) => (
              <option key={c} value={c}>
                {t(`capabilities.${c}`)}
              </option>
            ))}
          </select>
          <p className="muted ai-hint">{t(`hints.${capability}`)}</p>
        </div>

        {showProject ? (
          <div>
            <label className="label" htmlFor={`${ids}-project`}>
              {needsProject ? t('fields.project') : t('fields.projectOptional')}
            </label>
            <select
              id={`${ids}-project`}
              className="input"
              value={projectId}
              required={needsProject}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">{t('fields.chooseProject')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {capability === 'decomposition' && projectId ? (
          <div>
            <label className="label" htmlFor={`${ids}-task`}>
              {t('fields.task')}
            </label>
            <select
              id={`${ids}-task`}
              className="input"
              value={taskId}
              required
              disabled={tasks === null}
              onChange={(e) => setTaskId(e.target.value)}
            >
              {tasks && tasks.length === 0 ? <option value="">{t('fields.noTasks')}</option> : null}
              {(tasks ?? []).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {capability === 'content_draft' ? (
          <div>
            <label className="label" htmlFor={`${ids}-brand`}>
              {t('fields.brand')}
            </label>
            <select
              id={`${ids}-brand`}
              className="input"
              value={brandId}
              required
              onChange={(e) => setBrandId(e.target.value)}
            >
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {capability === 'summary' ? (
          <div>
            <label className="label" htmlFor={`${ids}-notes`}>
              {t('fields.notes')}
            </label>
            <textarea
              id={`${ids}-notes`}
              name="notes"
              className="input ai-textarea"
              rows={8}
              maxLength={20000}
            />
          </div>
        ) : (
          <div>
            <label className="label" htmlFor={`${ids}-prompt`}>
              {capability === 'report_query' || capability === 'knowledge'
                ? t('fields.question')
                : t('fields.prompt')}
            </label>
            <textarea
              id={`${ids}-prompt`}
              name="prompt"
              className="input ai-textarea"
              rows={4}
              maxLength={2000}
              required={NEEDS_PROMPT.includes(capability)}
            />
          </div>
        )}

        <div>
          <Button type="submit" variant="dark" loading={busy} disabled={!canSubmit}>
            {t('ask')}
          </Button>
        </div>
        <p className="muted ai-hint">{t('disclaimer')}</p>
      </form>

      <div className="ai-results" aria-live="polite">
        {busy ? (
          <p role="status" className="muted">
            {t('thinking')}
          </p>
        ) : null}
        {problem?.kind === 'unavailable' ? (
          <div className="ai-banner" role="alert" data-testid="ai-unavailable">
            <h2 className="h3">{t('unavailableTitle')}</h2>
            <p>{t('unavailableText')}</p>
            <Link href="/projects" className="btn">
              {t('continueWithoutAi')}
            </Link>
          </div>
        ) : null}
        {problem?.kind === 'error' ? (
          <p className="ai-error" role="alert">
            {KNOWN_ERRORS.includes(problem.code)
              ? t(`errors.${problem.code}`)
              : t('errors.generic')}
          </p>
        ) : null}
        {answer ? <AnswerView answer={answer} /> : null}
        {!busy && !answer && !problem ? <p className="muted">{t('empty')}</p> : null}
      </div>
    </div>
  );
}

function AnswerView({ answer }: { answer: AiAnswer }) {
  const t = useTranslations('ai');
  return (
    <div className="stack ai-answer">
      {answer.answer ? (
        <section className="card" aria-labelledby="ai-answer-h">
          <h2 className="h3" id="ai-answer-h">
            {t('answerHeading')}
          </h2>
          <p className="ai-text" data-testid="ai-answer">
            {answer.answer}
          </p>
          {answer.citations.length > 0 ? (
            <>
              <h3 className="h4">{t('sources')}</h3>
              <ul className="ai-list">
                {answer.citations.map((c) => (
                  <li key={`${c.sourceType}:${c.sourceId}`}>
                    <Link href={citationHref(c)}>{c.title}</Link>
                    <span className="muted"> · {t(`sourceTypes.${c.sourceType}`)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}
      {answer.report ? (
        <section className="card" aria-labelledby="ai-report-h">
          <h2 className="h3" id="ai-report-h">
            {t('reportHeading', { type: answer.report.type, count: answer.report.rowCount })}
          </h2>
          {answer.report.rows.length > 0 ? (
            <div className="ai-table-wrap">
              <table className="ai-table">
                <thead>
                  <tr>
                    {answer.report.columns.map((c) => (
                      <th key={c.key} scope="col">
                        {c.key}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {answer.report.rows.slice(0, 10).map((r, i) => (
                    <tr key={i}>
                      {answer.report!.columns.map((c) => (
                        <td key={c.key}>{cellText(r[c.key])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">{t('reportEmpty')}</p>
          )}
          <Link href="/reports">{t('openReports')}</Link>
        </section>
      ) : null}
      {answer.rejectedToolCalls.length > 0 ? (
        <p className="muted" role="note">
          {t('rejectedTools', { count: answer.rejectedToolCalls.length })}
        </p>
      ) : null}
      {answer.proposal ? <ProposalCard initial={answer.proposal} /> : null}
    </div>
  );
}

interface ItemView {
  title: string;
  detail: string;
}

function proposalItems(p: AiProposal): ItemView[] {
  const payload = p.payload as Record<string, unknown>;
  if (p.action === 'tasks.create') {
    return ((payload.tasks as { title: string; description: string }[]) ?? []).map((x) => ({
      title: x.title,
      detail: x.description,
    }));
  }
  if (p.action === 'risks.create') {
    return (
      (payload.risks as {
        title: string;
        description: string;
        probability: number;
        impact: number;
      }[]) ?? []
    ).map((x) => ({
      title: `${x.title} (P${x.probability} × I${x.impact})`,
      detail: x.description,
    }));
  }
  return [
    {
      title: String(payload.title ?? ''),
      detail: [payload.brief, payload.caption].filter(Boolean).join('\n\n'),
    },
  ];
}

function ProposalCard({ initial }: { initial: AiProposal }) {
  const t = useTranslations('ai');
  const [proposal, setProposal] = useState(initial);
  const [busy, setBusy] = useState<'apply' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = proposalItems(proposal);

  async function decide(kind: 'apply' | 'reject') {
    setBusy(kind);
    setError(null);
    const res =
      kind === 'apply'
        ? await applyProposalAction({
            id: proposal.id,
            payload: proposal.payload,
            payloadHash: proposal.payloadHash,
          })
        : await rejectProposalAction(proposal.id);
    setBusy(null);
    if (res.ok) setProposal(res.data);
    else setError(res.error.code);
  }

  const pending = proposal.status === 'pending';
  return (
    <section className="card ai-proposal" aria-labelledby="ai-proposal-h" data-testid="ai-proposal">
      <div className="ai-proposal-head">
        <h2 className="h3" id="ai-proposal-h">
          {t(`actions.${proposal.action.replace('.', '_')}`)}
        </h2>
        <Badge tone={pending ? 'amber' : proposal.status === 'applied' ? 'green' : 'gray'}>
          {t(`status.${proposal.status}`)}
        </Badge>
      </div>
      <p className="muted">{t('reviewHint')}</p>
      <ul className="ai-diff" aria-label={t('changes')}>
        {items.map((item, i) => (
          <li key={i}>
            <span className="ai-diff-mark" aria-hidden="true">
              +
            </span>
            <span className="sr-only">{t('added')}: </span>
            <strong>{item.title}</strong>
            {item.detail ? <span className="ai-text muted">{item.detail}</span> : null}
          </li>
        ))}
      </ul>
      {pending ? (
        <div className="ai-actions">
          <Button
            variant="dark"
            loading={busy === 'apply'}
            disabled={busy !== null}
            onClick={() => void decide('apply')}
          >
            {t('approve')}
          </Button>
          <Button
            loading={busy === 'reject'}
            disabled={busy !== null}
            onClick={() => void decide('reject')}
          >
            {t('reject')}
          </Button>
        </div>
      ) : null}
      <div role="status">
        {proposal.status === 'applied' ? (
          <p data-testid="ai-applied">
            {t('applied', { count: proposal.result?.created.length ?? 0 })}
          </p>
        ) : null}
        {proposal.status === 'rejected' ? <p>{t('rejected')}</p> : null}
      </div>
      {error ? (
        <p className="ai-error" role="alert">
          {KNOWN_ERRORS.includes(error) ? t(`errors.${error}`) : t('errors.generic')}
        </p>
      ) : null}
    </section>
  );
}
