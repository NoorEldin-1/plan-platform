'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Badge, Button, Field, Icon, Select, type IconName } from '@plan/ui';
import { askAction, listTasksAction } from '../../app/(shell)/ai/actions';
import {
  AI_UNAVAILABLE_CODES,
  type AiAnswer,
  type AiCapability,
  type AiProposal,
  type PickOption,
} from '../../lib/api/ai';
import { hasPermission } from '../../lib/permissions';
import { AiSettingsCard, SafetyCard, type AiPolicyView } from './ai-settings-panel';
import { KNOWN_ERRORS, ProposalCard } from './proposal-card';
import './ai.css';

const NONE = '__none';
const NEEDS_PROJECT: readonly AiCapability[] = ['planning', 'risks', 'workload', 'decomposition'];
const OPTIONAL_PROJECT: readonly AiCapability[] = ['summary', 'report_query', 'knowledge'];
const NEEDS_PROMPT: readonly AiCapability[] = [
  'planning',
  'content_draft',
  'report_query',
  'knowledge',
];
const CAP_ICON: Record<AiCapability, IconName> = {
  planning: 'target',
  decomposition: 'list',
  risks: 'alert',
  summary: 'users',
  content_draft: 'edit',
  workload: 'chart',
  report_query: 'pie',
  knowledge: 'book',
};

interface SourceRef {
  type: 'project' | 'task' | 'brand' | 'knowledge_document' | 'report';
  label: string;
  href: string;
}

type ChatMsg =
  | { id: number; role: 'user'; text: string }
  | { id: number; role: 'ai'; kind: 'help' }
  | { id: number; role: 'ai'; kind: 'error'; code: string }
  | {
      id: number;
      role: 'ai';
      kind: 'answer';
      answer: AiAnswer;
      sources: SourceRef[];
      targetLabel: string;
    }
  | { id: number; role: 'ai'; kind: 'earlier'; proposal: AiProposal; targetLabel: string };

const SOURCE_ICON: Record<SourceRef['type'], IconName> = {
  project: 'folder',
  task: 'checkSquare',
  brand: 'megaphone',
  knowledge_document: 'book',
  report: 'chart',
};

function citationHref(type: 'knowledge_document' | 'task' | 'project', id: string): string {
  if (type === 'knowledge_document') return `/knowledge/${id}`;
  if (type === 'task') return `/tasks/${id}`;
  return `/projects/${id}`;
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** A proposal's target, named from what the person can already see (the picker labels). */
function earlierTarget(
  p: AiProposal,
  projects: PickOption[],
  brands: PickOption[],
  fallback: string,
): string {
  const payload = p.payload as { projectId?: string; brandId?: string };
  if (payload.projectId) return projects.find((x) => x.id === payload.projectId)?.label ?? fallback;
  if (payload.brandId) return brands.find((x) => x.id === payload.brandId)?.label ?? fallback;
  return fallback;
}

/**
 * The AI assistant workspace (reference `/ai`): a conversation, capability chips with the context they need, a
 * composer, and the organization's AI settings beside it. Answers carry their sources and an audit line; changes are
 * only ever proposals that a person reviews and applies (see {@link ProposalCard}).
 */
export function AiWorkspace({
  projects,
  brands,
  canReport,
  permissions,
  userName,
  pending,
  policy,
}: {
  projects: PickOption[];
  brands: PickOption[];
  canReport: boolean;
  permissions: readonly string[];
  userName: string;
  pending: AiProposal[];
  policy: AiPolicyView | null;
}) {
  const t = useTranslations('ai');
  const uid = useId();
  const capabilities = (
    [
      'planning',
      'decomposition',
      'risks',
      'summary',
      'content_draft',
      'workload',
      ...(canReport ? (['report_query'] as const) : []),
      'knowledge',
    ] as AiCapability[]
  ).filter((c) => c !== 'content_draft' || brands.length > 0);

  const nextId = useRef(1);
  const id = () => nextId.current++;
  const [messages, setMessages] = useState<ChatMsg[]>(() => [
    { id: 0, role: 'ai', kind: 'help' },
    ...[...pending].reverse().map((proposal, i): ChatMsg => ({
      id: -(i + 1),
      role: 'ai',
      kind: 'earlier',
      proposal,
      targetLabel: earlierTarget(proposal, projects, brands, t('proposal.targetUnknown')),
    })),
  ]);
  const [capability, setCapability] = useState<AiCapability>('knowledge');
  const [projectId, setProjectId] = useState('');
  const [taskId, setTaskId] = useState('');
  const [tasks, setTasks] = useState<PickOption[] | null>(null);
  const [brandId, setBrandId] = useState(brands[0]?.id ?? '');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [down, setDown] = useState(false);
  const thread = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (capability !== 'decomposition' || !projectId) {
      setTasks(null);
      setTaskId('');
      return;
    }
    let alive = true;
    setTasks(null);
    void listTasksAction(projectId).then((res) => {
      if (!alive) return;
      setTasks(res.ok ? res.data : []);
      setTaskId(res.ok ? (res.data[0]?.id ?? '') : '');
    });
    return () => {
      alive = false;
    };
  }, [capability, projectId]);

  useEffect(() => {
    const el = thread.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const isSummary = capability === 'summary';
  const needsProject = NEEDS_PROJECT.includes(capability);
  const showProject = needsProject || OPTIONAL_PROJECT.includes(capability);
  const trimmed = text.trim();
  const canSend =
    !busy &&
    !down &&
    (!needsProject || projectId !== '') &&
    (capability !== 'decomposition' || taskId !== '') &&
    (capability !== 'content_draft' || brandId !== '') &&
    (!NEEDS_PROMPT.includes(capability) || trimmed !== '') &&
    (!isSummary || trimmed !== '' || projectId !== '');

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (!canSend) return;
    const project = projects.find((p) => p.id === projectId);
    const task = tasks?.find((o) => o.id === taskId);
    const brand = brands.find((b) => b.id === brandId);
    const targetLabel =
      (capability === 'decomposition' ? task?.label : undefined) ??
      (capability === 'content_draft' ? brand?.label : undefined) ??
      project?.label ??
      t('proposal.targetUnknown');
    const sources: SourceRef[] = [];
    if (project && capability !== 'content_draft')
      sources.push({ type: 'project', label: project.label, href: `/projects/${project.id}` });
    if (task && capability === 'decomposition')
      sources.push({ type: 'task', label: task.label, href: `/tasks/${task.id}` });
    if (brand && capability === 'content_draft')
      sources.push({ type: 'brand', label: brand.label, href: '/studio/brands' });

    const label = t(`capabilities.${capability}`);
    const said =
      trimmed !== ''
        ? isSummary
          ? `${label}: ${trimmed.length > 200 ? `${trimmed.slice(0, 200)}…` : trimmed}`
          : trimmed
        : `${label}: ${targetLabel}`;
    setMessages((m) => [...m, { id: id(), role: 'user', text: said }]);
    setText('');
    setBusy(true);
    const res = await askAction({
      capability,
      ...(trimmed !== '' ? (isSummary ? { notes: trimmed } : { prompt: trimmed }) : {}),
      ...(projectId && showProject ? { projectId } : {}),
      ...(capability === 'decomposition' && taskId ? { taskId } : {}),
      ...(capability === 'content_draft' && brandId ? { brandId } : {}),
    });
    setBusy(false);
    if (res.ok) {
      for (const c of res.data.citations)
        sources.push({
          type: c.sourceType,
          label: c.title,
          href: citationHref(c.sourceType, c.sourceId),
        });
      if (res.data.report)
        sources.push({ type: 'report', label: res.data.report.type, href: '/reports' });
      setMessages((m) => [
        ...m,
        { id: id(), role: 'ai', kind: 'answer', answer: res.data, sources, targetLabel },
      ]);
      return;
    }
    if (AI_UNAVAILABLE_CODES.includes(res.error.code)) setDown(true);
    else setMessages((m) => [...m, { id: id(), role: 'ai', kind: 'error', code: res.error.code }]);
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  const unavailable = t('composer.unavailable');
  return (
    <div className="grid g-main ai-grid">
      <section className="card ai-chat" aria-labelledby={`${uid}-h`}>
        <div className="card-head">
          <div>
            <h2 className="h3" id={`${uid}-h`}>
              {t('assistant')}
            </h2>
            <div className="sub">{t('assistantSub')}</div>
          </div>
          {down ? (
            <Badge tone="red" dot data-testid="ai-state">
              {t('state.unavailable')}
            </Badge>
          ) : (
            <Badge tone="green" dot data-testid="ai-state">
              {t('state.available')}
            </Badge>
          )}
        </div>
        {down ? (
          <div className="banner danger ai-down" role="alert" data-testid="ai-unavailable">
            <Icon name="wifiOff" size={16} />
            <div>
              <b>{t('unavailableTitle')}</b>
              <br />
              {t('unavailableText')}
              <div className="row wrap" style={{ marginTop: 8 }}>
                <Link href="/projects" className="btn btn-sm">
                  {t('continueWithoutAi')}
                </Link>
                {hasPermission(permissions, 'knowledge.read') ? (
                  <Link href="/knowledge" className="btn btn-sm">
                    {t('keywordSearch')}
                  </Link>
                ) : null}
                {canReport ? (
                  <Link href="/reports" className="btn btn-sm">
                    {t('openReports')}
                  </Link>
                ) : null}
                <Button size="sm" onClick={() => setDown(false)}>
                  {t('tryAgain')}
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        <div
          className="ai-thread"
          ref={thread}
          role="log"
          aria-live="polite"
          aria-label={t('conversation')}
          tabIndex={0}
        >
          {messages.map((m) => (
            <Message key={m.id} m={m} permissions={permissions} userName={userName} />
          ))}
          {busy ? (
            <div className="ai-msg">
              <span className="ai-ava">
                <Icon name="sparkles" size={16} />
              </span>
              <div className="ai-bubble ai-typing" role="status" aria-label={t('thinking')}>
                <i />
                <i />
                <i />
              </div>
            </div>
          ) : null}
        </div>

        <div className="ai-caps" role="group" aria-label={t('capabilitiesLabel')}>
          {capabilities.map((c) => (
            <button
              key={c}
              type="button"
              className="chip ai-cap"
              aria-pressed={capability === c}
              disabled={down || busy}
              data-capability={c}
              onClick={() => {
                setCapability(c);
                setText('');
              }}
            >
              <Icon name={CAP_ICON[c]} size={14} />
              {t(`capabilities.${c}`)}
            </button>
          ))}
        </div>

        {showProject || capability === 'content_draft' ? (
          <div className="ai-ctx">
            {showProject ? (
              <Field
                label={needsProject ? t('fields.project') : t('fields.projectOptional')}
                required={needsProject}
              >
                <Select
                  value={projectId || NONE}
                  disabled={down || busy}
                  placeholder={t('fields.chooseProject')}
                  onChange={(v) => setProjectId(v === NONE ? '' : v)}
                  options={[
                    ...(needsProject ? [] : [{ value: NONE, label: t('fields.noProject') }]),
                    ...projects.map((p) => ({ value: p.id, label: p.label })),
                  ]}
                />
              </Field>
            ) : null}
            {capability === 'decomposition' && projectId ? (
              <Field label={t('fields.task')} required>
                <Select
                  value={taskId}
                  disabled={down || busy || tasks === null}
                  placeholder={
                    tasks && tasks.length === 0 ? t('fields.noTasks') : t('fields.chooseTask')
                  }
                  onChange={setTaskId}
                  options={(tasks ?? []).map((o) => ({ value: o.id, label: o.label }))}
                />
              </Field>
            ) : null}
            {capability === 'content_draft' ? (
              <Field label={t('fields.brand')} required>
                <Select
                  value={brandId}
                  disabled={down || busy}
                  placeholder={t('fields.chooseBrand')}
                  onChange={setBrandId}
                  options={brands.map((b) => ({ value: b.id, label: b.label }))}
                />
              </Field>
            ) : null}
          </div>
        ) : null}
        <p className="hint ai-cap-hint">{t(`hints.${capability}`)}</p>

        <form className="ai-composer" onSubmit={(e) => void send(e)} aria-busy={busy}>
          <textarea
            className="input ai-input"
            rows={isSummary ? 4 : 1}
            maxLength={isSummary ? 20000 : 2000}
            value={text}
            disabled={down}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            aria-label={t('composer.label')}
            placeholder={
              down
                ? unavailable
                : isSummary
                  ? t('composer.notes')
                  : capability === 'report_query' || capability === 'knowledge'
                    ? t('composer.question')
                    : t('composer.prompt')
            }
          />
          <Button
            type="submit"
            variant="dark"
            iconOnly
            aria-label={t('composer.send')}
            disabled={!canSend}
          >
            <Icon name="send" size={16} flip />
          </Button>
        </form>
      </section>

      <aside className="col">
        <AiSettingsCard policy={policy} />
        <SafetyCard />
      </aside>
    </div>
  );
}

function Message({
  m,
  permissions,
  userName,
}: {
  m: ChatMsg;
  permissions: readonly string[];
  userName: string;
}) {
  const t = useTranslations('ai');
  if (m.role === 'user') {
    return (
      <div className="ai-msg ai-user">
        <div className="ai-bubble">{m.text}</div>
      </div>
    );
  }
  const frame = (body: ReactNode) => (
    <div className="ai-msg">
      <span className="ai-ava">
        <Icon name="sparkles" size={16} />
      </span>
      <div className="ai-body">{body}</div>
    </div>
  );
  if (m.kind === 'help') return frame(<div className="ai-bubble">{t('help')}</div>);
  if (m.kind === 'error') {
    return frame(
      <div className="ai-bubble ai-bubble-error" role="alert">
        {KNOWN_ERRORS.includes(m.code) ? t(`errors.${m.code}`) : t('errors.generic')}
      </div>,
    );
  }
  if (m.kind === 'earlier') {
    return frame(
      <>
        <div className="ai-bubble">{t('earlierProposal')}</div>
        <ProposalCard
          initial={m.proposal}
          targetLabel={m.targetLabel}
          correlationId={null}
          permissions={permissions}
          userName={userName}
        />
      </>,
    );
  }
  const a = m.answer;
  const text =
    a.capability === 'report_query' && a.report
      ? t('reportAnswer', { type: a.report.type, count: a.report.rowCount })
      : (a.answer ?? (a.proposal ? t(`intro.${a.capability}`) : t('noAnswer')));
  return frame(
    <>
      <div className="ai-bubble">
        <span className="ai-text" data-testid="ai-answer">
          {text}
        </span>
        {a.report ? (
          a.report.rows.length > 0 ? (
            <div className="ai-table-wrap">
              <table className="ai-table">
                <thead>
                  <tr>
                    {a.report.columns.map((c) => (
                      <th key={c.key} scope="col">
                        {c.label ?? c.key}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {a.report.rows.slice(0, 10).map((r, i) => (
                    <tr key={i}>
                      {a.report!.columns.map((c) => (
                        <td key={c.key}>{cellText(r[c.key])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">{t('reportEmpty')}</p>
          )
        ) : null}
      </div>
      {a.rejectedToolCalls.length > 0 ? (
        <p className="hint" role="note">
          {t('rejectedTools', { count: a.rejectedToolCalls.length })}
        </p>
      ) : null}
      {a.proposal ? (
        <ProposalCard
          initial={a.proposal}
          targetLabel={m.targetLabel}
          correlationId={a.correlationId}
          permissions={permissions}
          userName={userName}
        />
      ) : null}
      {m.sources.length > 0 ? (
        <div className="ai-sources">
          <span className="eyebrow">{t('sources')}</span>
          {m.sources.map((s) => (
            <Link key={`${s.type}:${s.href}`} className="ai-src" href={s.href}>
              <Icon name={SOURCE_ICON[s.type]} size={13} />
              <span>{s.label}</span>
            </Link>
          ))}
        </div>
      ) : null}
      {a.excluded > 0 ? (
        <div className="hint">
          <Icon name="lock" size={12} /> {t('excluded', { count: a.excluded })}
        </div>
      ) : null}
      <div className="ai-audit mono" data-testid="ai-audit">
        <Icon name="shield" size={12} /> {t('audit.label')} · {t('audit.correlation')}{' '}
        {a.correlationId ?? '-'} · {a.model} · {t('audit.redacted')}: {a.redactions}
      </div>
    </>,
  );
}
